import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { CoursesService } from './courses.service';
import { hasContent } from './lesson-versions.service';

export type SnapshotReason = 'ai_regenerate' | 'restore';
export const KEPT_SNAPSHOTS = 3;

type BlockTree = { id: string; type: string; contentUrl: string | null; contentKey: string | null; contentJson: unknown; sortOrder: number };
type LessonTree = {
  id: string;
  title: string;
  sortOrder: number;
  durationMinutes: number;
  required: boolean;
  tags: string[];
  aiWritten: boolean;
  reviewedAt: string | null;
  aiNotes: unknown;
  blocks: BlockTree[];
};
export type ModuleTree = { id: string; title: string; sortOrder: number; lessons: LessonTree[] };

// Everything of a draft that a rewrite of the whole course throws away.
const treeSelect = {
  id: true,
  title: true,
  sortOrder: true,
  lessons: {
    orderBy: { sortOrder: 'asc' },
    select: {
      id: true, title: true, sortOrder: true, durationMinutes: true, required: true, tags: true, aiWritten: true, reviewedAt: true, aiNotes: true,
      blocks: { orderBy: { sortOrder: 'asc' }, select: { id: true, type: true, contentUrl: true, contentKey: true, contentJson: true, sortOrder: true } },
    },
  },
} satisfies Prisma.ModuleSelect;

@Injectable()
export class CourseSnapshotsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
  ) {}

  // Saves the course as it is. Call it right before its modules are deleted. A course with nothing written has nothing to lose.
  async snapshot(courseId: string, reason: SnapshotReason) {
    const course = await this.prisma.course.findUnique({ where: { id: courseId }, select: { title: true, modules: { orderBy: { sortOrder: 'asc' }, select: treeSelect } } });
    if (!course) return;
    const lessons = course.modules.flatMap((m) => m.lessons);
    if (!lessons.some((l) => hasContent(l.blocks))) return;
    await this.prisma.courseSnapshot.create({
      data: { courseId, reason, title: course.title, tree: course.modules as unknown as Prisma.InputJsonValue, moduleCount: course.modules.length, lessonCount: lessons.length },
    });
    const old = await this.prisma.courseSnapshot.findMany({ where: { courseId }, orderBy: { createdAt: 'desc' }, skip: KEPT_SNAPSHOTS, select: { id: true } });
    if (old.length > 0) await this.prisma.courseSnapshot.deleteMany({ where: { id: { in: old.map((s) => s.id) } } });
  }

  async list(ability: AppAbility, courseId: string) {
    await this.courses.findCourseOrThrow(ability, courseId, 'update');
    const rows = await this.prisma.courseSnapshot.findMany({ where: { courseId }, orderBy: { createdAt: 'desc' }, select: { id: true, reason: true, title: true, createdAt: true, moduleCount: true, lessonCount: true } });
    return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
  }

  // Puts an earlier outline back. What the course holds now is saved first, so a restore can be undone too.
  async restore(ability: AppAbility, courseId: string, snapshotId: string) {
    await this.courses.findCourseOrThrow(ability, courseId, 'update');
    const [course, snapshot, enrolled] = await Promise.all([
      this.prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { status: true, aiJobId: true } }),
      this.prisma.courseSnapshot.findFirst({ where: { id: snapshotId, courseId } }),
      this.prisma.enrollment.count({ where: { courseId } }),
    ]);
    if (!snapshot) throw new NotFoundException('Snapshot not found');
    if (course.status !== 'draft') throw new ConflictException('A published course cannot be put back. Unpublish it first.');
    if (course.aiJobId) throw new ConflictException('The AI is writing this course. Wait for it to finish.');
    if (enrolled > 0) throw new ConflictException('People already started this course, so an earlier outline cannot be put back.');

    await this.snapshot(courseId, 'restore');
    const modules = snapshot.tree as unknown as ModuleTree[];
    await this.prisma.$transaction([
      this.prisma.module.deleteMany({ where: { courseId } }),
      this.prisma.course.update({ where: { id: courseId }, data: { title: snapshot.title } }),
      ...modules.map((m) =>
        this.prisma.module.create({
          data: {
            id: m.id,
            courseId,
            title: m.title,
            sortOrder: m.sortOrder,
            lessons: {
              create: m.lessons.map((l) => ({
                id: l.id,
                title: l.title,
                sortOrder: l.sortOrder,
                durationMinutes: l.durationMinutes,
                required: l.required,
                tags: l.tags,
                aiWritten: l.aiWritten,
                reviewedAt: l.reviewedAt ? new Date(l.reviewedAt) : null,
                aiNotes: (l.aiNotes ?? Prisma.JsonNull) as Prisma.InputJsonValue,
                blocks: {
                  create: l.blocks.map((b) => ({ id: b.id, type: b.type as never, contentUrl: b.contentUrl, contentKey: b.contentKey, contentJson: (b.contentJson ?? Prisma.JsonNull) as Prisma.InputJsonValue, sortOrder: b.sortOrder })),
                },
              })),
            },
          },
        }),
      ),
    ]);
    return { courseId, moduleCount: modules.length };
  }
}
