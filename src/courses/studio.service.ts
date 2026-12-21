import { Injectable } from '@nestjs/common';
import { accessibleBy } from '@casl/prisma';
import { PrismaService } from '../prisma/prisma.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { PeopleService } from '../users/people.service';
import { courseTreeInclude } from '../assignments/learner-activity';
import { certificateInfo, courseCard, CourseTree, lessonKind } from '../assignments/learner-course';
import { blockersOf, qualityChecks } from './quality-checks';
import { CoursesService, CourseAction } from './courses.service';

const QUICK_PROMPTS = ['Phishing awareness for office staff', 'GDPR basics for new hires', 'Safe use of AI tools'];

// Read side of Course Studio: the start screen, the review screen and the
// publish dialog. Writing stays in the course routes the builder also uses.
@Injectable()
export class StudioService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
    private readonly people: PeopleService,
  ) {}

  private async tree(ability: AppAbility, id: string, action: CourseAction): Promise<CourseTree> {
    await this.courses.findCourseOrThrow(ability, id, action);
    return this.prisma.course.findUniqueOrThrow({ where: { id }, include: courseTreeInclude });
  }

  async home(ability: AppAbility) {
    const [templates, drafts] = await Promise.all([
      this.prisma.course.findMany({
        where: { AND: [accessibleBy(ability, 'read').Course, { status: 'published' }] },
        orderBy: { publishedAt: 'desc' },
        take: 3,
        include: courseTreeInclude,
      }),
      this.prisma.course.findMany({
        where: { AND: [accessibleBy(ability, 'read').Course, { status: 'draft', aiGenerated: true }] },
        orderBy: { updatedAt: 'desc' },
        take: 10,
        include: courseTreeInclude,
      }),
    ]);
    return {
      quickPrompts: QUICK_PROMPTS,
      templates: templates.map((c) => {
        const card = courseCard(c);
        return { id: c.id, title: c.title, moduleCount: card.moduleCount, durationMinutes: card.durationMinutes };
      }),
      drafts: drafts.map((c) => {
        const lessons = c.modules.flatMap((m) => m.lessons);
        const reviewed = lessons.filter((l) => l.reviewedAt).length;
        const generating = !!c.aiJobId;
        return {
          courseId: c.id,
          title: c.title,
          state: generating ? ('generating' as const) : reviewed === 0 ? ('review_needed' as const) : ('editing' as const),
          reviewedPct: generating || lessons.length === 0 ? null : reviewed === 0 ? null : Math.round((reviewed / lessons.length) * 100),
          generating: generating ? { writtenLessons: lessons.filter((l) => l.aiWritten).length, totalLessons: lessons.length } : null,
          jobId: c.aiJobId,
          updatedAt: c.updatedAt.toISOString(),
        };
      }),
    };
  }

  // Admin view: the course tree with quiz answers, per-lesson review facts and the quality checks.
  async review(ability: AppAbility, id: string) {
    const course = await this.tree(ability, id, 'update');
    const lessons = course.modules.flatMap((m) => m.lessons);
    return {
      courseId: course.id,
      title: course.title,
      status: course.status,
      version: course.version,
      aiGenerated: course.aiGenerated,
      // True while the outline waits for the author to approve it, before any lesson is written.
      outlineApproval: course.aiDraft !== null && !course.aiJobId,
      reviewedLessonCount: lessons.filter((l) => l.reviewedAt).length,
      lessonCount: lessons.length,
      modules: course.modules,
      lessonMeta: Object.fromEntries(
        lessons.map((l) => [l.id, { kind: lessonKind(l), durationMinutes: l.durationMinutes, aiWritten: l.aiWritten, reviewed: !!l.reviewedAt }]),
      ),
      checks: qualityChecks(course),
    };
  }

  async publishChecks(ability: AppAbility, orgId: string, id: string) {
    const course = await this.tree(ability, id, 'publish');
    const checks = qualityChecks(course);
    const card = courseCard(course);
    const [everyoneCount, teams] = await Promise.all([
      this.prisma.user.count({ where: { orgId, deletedAt: null, deactivatedAt: null } }),
      this.people.teams(orgId),
    ]);
    return {
      canPublish: blockersOf(checks).length === 0,
      summary: {
        moduleCount: card.moduleCount,
        durationMinutes: card.durationMinutes,
        quizPassMarkPct: certificateInfo(course, false).finalQuizPassMarkPct ?? 0,
        languages: course.languages,
      },
      checks,
      audience: { everyoneCount, teams },
    };
  }
}
