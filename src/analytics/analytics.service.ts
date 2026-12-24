import { MIN_GROUP_ANONYMOUS } from '../company/named-results.service';
import { isFromEarlierRun } from '../assignments/runs';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { isQuizContent } from '../assignments/learner-course';
import { isGraded } from '../assignments/grading';
import { CoursesService } from '../courses/courses.service';

// Below this many answers a question's result could point at one person, so
// it is hidden from people who may not see named results (FA3.2.5).
const MIN_ANSWERS_ANONYMOUS = MIN_GROUP_ANONYMOUS;

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
  ) {}

  // Real, ownership-derived data (Assignment.dueDate + Enrollment.status) —
  // deliberately not a points/streak leaderboard, which this schema has no
  // data for. Ranks assignments whose due date has passed and whose
  // enrollment still isn't completed, worst-overdue first, so an admin sees
  // who needs a nudge before a compliance deadline, not who's "winning".
  // Same org boundary as orgOverview: orgId comes from the caller's JWT via
  // the Assignment relation, never a request param.
  async needsAttention(orgId: string, limit = 10) {
    const now = new Date();
    const overdueTargets = await this.prisma.assignmentTarget.findMany({
      where: { assignment: { orgId, dueDate: { lt: now } } },
      include: {
        user: { select: { id: true, name: true } },
        assignment: { select: { dueDate: true, course: { select: { id: true, title: true } } } },
      },
    });
    if (overdueTargets.length === 0) return [];

    const userIds = [...new Set(overdueTargets.map((t) => t.userId))];
    const courseIds = [...new Set(overdueTargets.map((t) => t.assignment.course.id))];
    const enrollments = await this.prisma.enrollment.findMany({
      where: { userId: { in: userIds }, courseId: { in: courseIds } },
      select: { userId: true, courseId: true, status: true, progressPct: true, cycleStartedAt: true },
    });
    const enrollmentByPair = new Map(enrollments.map((e) => [`${e.userId}:${e.courseId}`, e]));

    const MS_PER_DAY = 24 * 60 * 60 * 1000;
    return overdueTargets
      .map((t) => {
        const enrollment = enrollmentByPair.get(`${t.userId}:${t.assignment.course.id}`);
        return {
          userId: t.user.id,
          userName: t.user.name,
          courseId: t.assignment.course.id,
          courseTitle: t.assignment.course.title,
          dueDate: t.assignment.dueDate!.toISOString().slice(0, 10),
          daysOverdue: Math.floor((now.getTime() - t.assignment.dueDate!.getTime()) / MS_PER_DAY),
          progressPct: enrollment?.progressPct ?? 0,
          status: enrollment?.status ?? 'not_started',
          earlierRun: isFromEarlierRun(t.assignment.dueDate, enrollment),
        };
      })
      .filter((row) => row.status !== 'completed' && !row.earlierRun)
      .sort((a, b) => b.daysOverdue - a.daysOverdue)
      .slice(0, limit)
      .map(({ earlierRun: _, ...row }) => row);
  }

  // findCourseOrThrow enforces the cross-org 404 — a bare
  // `courseCompletionStats.findMany({ where: { courseId } })` would happily
  // return another org's numbers to a caller who only has the *type*-level
  // `analytics:view_org` permission, since Analytics itself has no
  // accessibleBy() scoping.
  async courseStats(ability: AppAbility, courseId: string, namedResults: boolean) {
    await this.courses.findCourseOrThrow(ability, courseId, 'read');
    const rows = await this.prisma.courseCompletionStats.findMany({
      where: { courseId },
      orderBy: { date: 'asc' },
    });
    return rows.filter((row) => namedResults || row.enrolledCount >= MIN_GROUP_ANONYMOUS).map((row) => ({
      date: row.date.toISOString().slice(0, 10),
      enrolledCount: row.enrolledCount,
      completedCount: row.completedCount,
      avgProgressPct: row.avgProgressPct,
    }));
  }

  // What learners answered to the questions that have no right answer: how many chose each option of a survey,
  // and the text of each essay. Only each learner's latest attempt counts. Without named results a question shows
  // nothing until enough people answered, and no names are given (FA3.2.5).
  async responses(ability: AppAbility, courseId: string, namedResults: boolean) {
    await this.courses.findCourseOrThrow(ability, courseId, 'read');
    const blocks = await this.prisma.lessonBlock.findMany({
      where: { type: 'quiz', lesson: { module: { courseId } } },
      select: { id: true, contentJson: true, sortOrder: true, lesson: { select: { id: true, title: true, sortOrder: true, module: { select: { sortOrder: true } } } } },
    });
    blocks.sort((a, b) => a.lesson.module.sortOrder - b.lesson.module.sortOrder || a.lesson.sortOrder - b.lesson.sortOrder || a.sortOrder - b.sortOrder);
    const asked = blocks.flatMap((block) => (isQuizContent(block.contentJson) ? block.contentJson.questions.filter((q) => q.type === 'survey' || q.type === 'essay').map((q) => ({ block, q })) : []));
    if (asked.length === 0) return { courseId, questions: [] };

    const events = await this.prisma.learningEvent.findMany({
      where: { verb: 'quiz_submitted', objectId: { in: [...new Set(asked.map((a) => a.block.id))] } },
      orderBy: { createdAt: 'asc' },
      select: { userId: true, objectId: true, result: true, createdAt: true },
    });
    // The newest attempt of each learner replaces the older ones.
    const latest = new Map<string, (typeof events)[number]>();
    for (const e of events) latest.set(`${e.userId}:${e.objectId}`, e);
    const names = namedResults ? new Map((await this.prisma.user.findMany({ where: { id: { in: [...new Set([...latest.values()].map((e) => e.userId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name])) : new Map<string, string>();

    const questions = asked.map(({ block, q }) => {
      const given = [...latest.values()].flatMap((e) => {
        if (e.objectId !== block.id) return [];
        const value = (e.result as { responses?: Record<string, string> } | null)?.responses?.[q.id];
        return value ? [{ value, userId: e.userId, at: e.createdAt.toISOString() }] : [];
      });
      const base = { questionId: q.id, prompt: q.prompt, type: q.type as 'survey' | 'essay', lessonId: block.lesson.id, lessonTitle: block.lesson.title, answeredCount: given.length };
      if (given.length > 0 && !namedResults && given.length < MIN_ANSWERS_ANONYMOUS) return { ...base, shown: false as const, options: [], answers: [] };
      if (q.type === 'survey') {
        const options = q.options.map((o) => {
          const count = given.filter((g) => g.value === o.id).length;
          return { id: o.id, text: o.text, count, pct: given.length ? Math.round((count / given.length) * 100) : 0 };
        });
        return { ...base, shown: true as const, options, answers: [] };
      }
      const answers = given.map((g) => ({ text: g.value, at: g.at, name: names.get(g.userId) ?? null })).sort((a, b) => b.at.localeCompare(a.at));
      return { ...base, shown: true as const, options: [], answers };
    });
    return { courseId, questions };
  }

  // Completion rate of the course and, for each quiz question, the share of
  // answers that were right (FA3.2.6). Counts every submitted attempt.
  async questionStats(ability: AppAbility, courseId: string, namedResults: boolean) {
    await this.courses.findCourseOrThrow(ability, courseId, 'read');
    const blocks = await this.prisma.lessonBlock.findMany({
      where: { type: 'quiz', lesson: { module: { courseId } } },
      select: { id: true, contentJson: true, sortOrder: true, lesson: { select: { id: true, title: true, sortOrder: true, module: { select: { sortOrder: true } } } } },
    });
    blocks.sort((a, b) => a.lesson.module.sortOrder - b.lesson.module.sortOrder || a.lesson.sortOrder - b.lesson.sortOrder || a.sortOrder - b.sortOrder);

    const [events, enrollments, completed] = await Promise.all([
      this.prisma.learningEvent.findMany({ where: { verb: 'quiz_submitted', objectId: { in: blocks.map((b) => b.id) } }, select: { objectId: true, result: true } }),
      this.prisma.enrollment.count({ where: { courseId } }),
      this.prisma.enrollment.count({ where: { courseId, status: 'completed' } }),
    ]);
    const tally = new Map<string, { right: number; total: number }>();
    for (const { result } of events) {
      const answers = (result as { questions?: Record<string, boolean> } | null)?.questions;
      for (const [questionId, right] of Object.entries(answers ?? {})) {
        const t = tally.get(questionId) ?? { right: 0, total: 0 };
        t.total++;
        if (right) t.right++;
        tally.set(questionId, t);
      }
    }

    const questions = blocks.flatMap((block) =>
      (isQuizContent(block.contentJson) ? block.contentJson.questions.filter(isGraded) : []).map((q) => {
        const t = tally.get(q.id) ?? { right: 0, total: 0 };
        const shown = t.total > 0 && (namedResults || t.total >= MIN_ANSWERS_ANONYMOUS);
        const correctPct = shown ? Math.round((t.right / t.total) * 100) : null;
        return {
          questionId: q.id,
          prompt: q.prompt,
          lessonId: block.lesson.id,
          lessonTitle: block.lesson.title,
          answeredCount: t.total,
          correctPct,
          difficulty: correctPct === null ? null : correctPct >= 80 ? ('easy' as const) : correctPct >= 50 ? ('medium' as const) : ('hard' as const),
        };
      }),
    );
    return { courseId, enrolledCount: enrollments, completionRatePct: enrollments ? Math.round((completed / enrollments) * 100) : null, questions };
  }

  // Ownership-scoped (userId comes from the caller's own JWT, same as
  // EnrollmentsService's /enrollments/me) — unlike orgOverview/needsAttention
  // this has no `view_org` gate, since it's a learner's own dashboard stat,
  // not an admin view. Derived live from LearningEvent (no rollup table for
  // this — 7 days of raw events is cheap to aggregate on read), zero-filled
  // so the chart always has 7 points even on quiet days.
  async weeklyActivity(userId: string) {
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    since.setUTCDate(since.getUTCDate() - 6);

    const events = await this.prisma.learningEvent.findMany({
      where: { userId, createdAt: { gte: since } },
      select: { createdAt: true },
    });

    const counts = new Map<string, number>();
    for (const event of events) {
      const day = event.createdAt.toISOString().slice(0, 10);
      counts.set(day, (counts.get(day) ?? 0) + 1);
    }

    const days: { date: string; count: number }[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(since);
      d.setUTCDate(since.getUTCDate() + i);
      const key = d.toISOString().slice(0, 10);
      days.push({ date: key, count: counts.get(key) ?? 0 });
    }
    return days;
  }
}
