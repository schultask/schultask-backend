import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { CoursesService } from './courses.service';

export type VersionReason = 'ai_write' | 'ai_block' | 'restore';
type StoredBlock = { type: string; contentUrl: string | null; contentKey: string | null; contentJson: unknown; sortOrder: number };

export const KEPT_VERSIONS = 10;

// A lesson with only the empty text block the outline made has nothing to lose, so it is not worth a version.
export function hasContent(blocks: { type: string; contentJson: unknown; contentKey?: string | null; contentUrl?: string | null }[]): boolean {
  return blocks.some((b) => {
    if (b.type !== 'text') return true;
    const body = (b.contentJson as { body?: unknown } | null)?.body;
    return typeof body === 'string' ? body.replace(/<[^>]*>/g, '').trim() !== '' : Object.keys((b.contentJson as object) ?? {}).length > 0;
  });
}

// A line of what a version holds, for the list: the first text it has.
export function previewOf(blocks: StoredBlock[]): string {
  for (const b of blocks) {
    const json = (b.contentJson ?? {}) as { body?: unknown; heading?: unknown };
    const text = typeof json.body === 'string' ? json.body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
    if (text) return text.slice(0, 140);
  }
  return '';
}

@Injectable()
export class LessonVersionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
  ) {}

  // Saves what the lesson holds now. Call it right before the blocks are replaced.
  async snapshot(lessonId: string, reason: VersionReason) {
    const lesson = await this.prisma.lesson.findUnique({ where: { id: lessonId }, select: { title: true, blocks: { orderBy: { sortOrder: 'asc' } } } });
    if (!lesson || !hasContent(lesson.blocks)) return;
    const blocks: StoredBlock[] = lesson.blocks.map((b) => ({ type: b.type, contentUrl: b.contentUrl, contentKey: b.contentKey, contentJson: b.contentJson, sortOrder: b.sortOrder }));
    await this.prisma.lessonVersion.create({ data: { lessonId, reason, title: lesson.title, blocks: blocks as unknown as Prisma.InputJsonValue } });
    const old = await this.prisma.lessonVersion.findMany({ where: { lessonId }, orderBy: { createdAt: 'desc' }, skip: KEPT_VERSIONS, select: { id: true } });
    if (old.length > 0) await this.prisma.lessonVersion.deleteMany({ where: { id: { in: old.map((v) => v.id) } } });
  }

  async list(ability: AppAbility, moduleId: string, lessonId: string) {
    await this.courses.findLessonOrThrow(ability, moduleId, lessonId, 'update');
    const versions = await this.prisma.lessonVersion.findMany({ where: { lessonId }, orderBy: { createdAt: 'desc' } });
    return versions.map((v) => {
      const blocks = v.blocks as unknown as StoredBlock[];
      return { id: v.id, reason: v.reason, title: v.title, createdAt: v.createdAt.toISOString(), blockCount: blocks.length, preview: previewOf(blocks) };
    });
  }

  // Puts an earlier version back. What the lesson holds now is saved first, so a restore can be undone too.
  async restore(ability: AppAbility, moduleId: string, lessonId: string, versionId: string) {
    await this.courses.findLessonOrThrow(ability, moduleId, lessonId, 'update');
    const version = await this.prisma.lessonVersion.findFirst({ where: { id: versionId, lessonId } });
    if (!version) throw new NotFoundException('Version not found');
    const module = await this.prisma.module.findUniqueOrThrow({ where: { id: moduleId }, select: { courseId: true } });
    // The blocks are made new, which would erase what learners already finished in them.
    if ((await this.prisma.enrollment.count({ where: { courseId: module.courseId } })) > 0) {
      throw new ConflictException('People already started this course, so a lesson cannot be put back. Duplicate the course to work on an earlier version.');
    }
    await this.snapshot(lessonId, 'restore');
    const blocks = version.blocks as unknown as StoredBlock[];
    await this.prisma.$transaction([
      this.prisma.lessonBlock.deleteMany({ where: { lessonId } }),
      this.prisma.lessonBlock.createMany({
        data: blocks.map((b, sortOrder) => ({ lessonId, type: b.type as never, contentUrl: b.contentUrl, contentKey: b.contentKey, contentJson: (b.contentJson ?? Prisma.JsonNull) as Prisma.InputJsonValue, sortOrder })),
      }),
    ]);
    return this.prisma.lessonBlock.findMany({ where: { lessonId }, orderBy: { sortOrder: 'asc' } });
  }
}
