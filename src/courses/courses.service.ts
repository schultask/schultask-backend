import { practiceFeedback } from '../assignments/learner-course';
import { AnswerQuestionDto } from '../assignments/dto/answer-question.dto';
import { BadRequestException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { accessibleBy } from '@casl/prisma';
import { CourseStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../storage/storage.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { apiError } from '../common/api-error';
import { courseTreeInclude } from '../assignments/learner-activity';
import { blockersOf, qualityChecks } from './quality-checks';
import { EMBED_HOSTS, isAllowedEmbedUrl } from './embed-hosts';
import { CreateCourseDto } from './dto/create-course.dto';
import { UpdateCourseDto } from './dto/update-course.dto';
import { CreateModuleDto } from './dto/create-module.dto';
import { UpdateModuleDto } from './dto/update-module.dto';
import { CreateLessonDto } from './dto/create-lesson.dto';
import { UpdateLessonDto } from './dto/update-lesson.dto';
import { CreateBlockDto } from './dto/create-block.dto';
import { UpdateBlockDto } from './dto/update-block.dto';
import { ReorderDto } from './dto/reorder.dto';
import { blockContentProblem } from './block-content';

type Actor = { id: string; orgId: string };
export type CourseAction = 'read' | 'update' | 'delete' | 'publish';

@Injectable()
export class CoursesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  // Every course-scoped route (course itself, or a module/lesson/assignment
  // reached through it) goes through this: the guard only checks the *type*
  // of ability ("can this user read/update *a* Course"), not the specific
  // row, so resolving the instance here is what turns cross-org access into
  // a 404 instead of a leak. See PROGRESS.md's Phase 3 hardening notes.
  // Public: AssignmentsService reuses it rather than duplicating the check.
  async findCourseOrThrow(ability: AppAbility, id: string, action: CourseAction) {
    const course = await this.prisma.course.findFirst({
      where: { AND: [{ id }, accessibleBy(ability, action).Course] },
    });
    if (!course) throw new NotFoundException('Course not found');
    return course;
  }

  async create(orgId: string, userId: string, dto: CreateCourseDto) {
    return this.prisma.course.create({
      data: { orgId, createdBy: userId, ...dto },
    });
  }

  async findAll(ability: AppAbility) {
    return this.prisma.course.findMany({
      where: accessibleBy(ability, 'read').Course,
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(ability: AppAbility, id: string) {
    const course = await this.findCourseOrThrow(ability, id, 'read');
    const modules = await this.prisma.module.findMany({
      where: { courseId: course.id },
      orderBy: { sortOrder: 'asc' },
      include: {
        lessons: {
          orderBy: { sortOrder: 'asc' },
          include: { blocks: { orderBy: { sortOrder: 'asc' } } },
        },
      },
    });
    return { ...course, modules };
  }

  async update(ability: AppAbility, actor: Actor, id: string, dto: UpdateCourseDto) {
    const course = await this.findCourseOrThrow(ability, id, 'update');
    const updated = await this.prisma.course.update({ where: { id }, data: dto });
    if (course.status === 'published') await this.auditCourse(actor, 'course.updated', id, { fields: Object.keys(dto) });
    return updated;
  }

  async remove(ability: AppAbility, actor: Actor, id: string) {
    const course = await this.findCourseOrThrow(ability, id, 'delete');
    if (course.thumbnailKey) await this.storage.deleteObject(course.thumbnailKey);
    await this.prisma.course.delete({ where: { id } });
    if (course.status === 'published') await this.auditCourse(actor, 'course.deleted', id, { title: course.title });
  }

  async publish(ability: AppAbility, actor: Actor, id: string) {
    await this.findCourseOrThrow(ability, id, 'publish');
    const tree = await this.prisma.course.findUniqueOrThrow({ where: { id }, include: courseTreeInclude });
    const blockers = blockersOf(qualityChecks(tree));
    if (blockers.length > 0) throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'publish_blocked', blockers[0].message);
    const published = await this.prisma.course.update({ where: { id }, data: { status: CourseStatus.published, publishedAt: new Date() } });
    await this.auditCourse(actor, 'course.published', id);
    return published;
  }

  private auditCourse(actor: Actor, action: string, courseId: string, details?: Prisma.InputJsonValue) {
    return this.audit.log({ orgId: actor.orgId, userId: actor.id, action, objectType: 'course', objectId: courseId, details });
  }

  async setThumbnail(ability: AppAbility, id: string, file: Express.Multer.File) {
    const course = await this.findCourseOrThrow(ability, id, 'update');
    const oldKey = course.thumbnailKey;
    const key = `courses/${id}/${randomUUID()}-${file.originalname}`;
    await this.storage.putObject(key, file.buffer, file.mimetype);
    // Delete the old object only after the DB row points at the new one —
    // if the update below failed first, the DB would reference a key that
    // no longer exists in MinIO.
    const updated = await this.prisma.course.update({ where: { id }, data: { thumbnailKey: key } });
    if (oldKey) await this.storage.deleteObject(oldKey);
    return updated;
  }

  async getThumbnailStream(ability: AppAbility, id: string) {
    const course = await this.findCourseOrThrow(ability, id, 'read');
    if (!course.thumbnailKey) throw new NotFoundException('Course has no thumbnail');
    const [stream, contentType] = await Promise.all([
      this.storage.getObjectStream(course.thumbnailKey),
      this.storage.getContentType(course.thumbnailKey),
    ]);
    return { stream, contentType };
  }

  // --- Modules (scoped by resolving the parent course's ability first —
  // modules carry no org_id of their own, see schema.prisma) ---

  async createModule(ability: AppAbility, courseId: string, dto: CreateModuleDto) {
    await this.findCourseOrThrow(ability, courseId, 'update');
    return this.prisma.module.create({
      data: { courseId, title: dto.title, sortOrder: dto.sortOrder ?? 0 },
    });
  }

  async updateModule(ability: AppAbility, courseId: string, moduleId: string, dto: UpdateModuleDto) {
    await this.findCourseOrThrow(ability, courseId, 'update');
    const module = await this.prisma.module.findFirst({ where: { id: moduleId, courseId } });
    if (!module) throw new NotFoundException('Module not found');
    return this.prisma.module.update({ where: { id: moduleId }, data: dto });
  }

  async removeModule(ability: AppAbility, courseId: string, moduleId: string) {
    await this.findCourseOrThrow(ability, courseId, 'update');
    const module = await this.prisma.module.findFirst({ where: { id: moduleId, courseId } });
    if (!module) throw new NotFoundException('Module not found');
    await this.prisma.module.delete({ where: { id: moduleId } });
  }

  // Drag-and-drop reorder: the client sends the full new order, not a
  // moved-id + target-index delta, so sortOrder can just be set to array
  // index directly. The `order` set is checked against the course's actual
  // modules first — prisma.module.update({ where: { id } }) has no courseId
  // filter, so skipping this check would let a caller slip another course's
  // (possibly another org's) module id into the array and silently move it.
  // A mismatch means the client's view is stale, not a permission problem,
  // so it 400s rather than 404s.
  async reorderModules(ability: AppAbility, courseId: string, dto: ReorderDto) {
    await this.findCourseOrThrow(ability, courseId, 'update');
    const modules = await this.prisma.module.findMany({ where: { courseId }, select: { id: true } });
    const actualIds = new Set(modules.map((m) => m.id));
    const givenIds = new Set(dto.order);
    if (actualIds.size !== givenIds.size || [...actualIds].some((id) => !givenIds.has(id))) {
      throw new BadRequestException('Reorder list does not match this course\'s modules');
    }
    await this.prisma.$transaction(
      dto.order.map((id, index) => this.prisma.module.update({ where: { id }, data: { sortOrder: index } })),
    );
  }

  // --- Lessons (scoped by resolving module -> course -> ability) ---

  // Public: LessonsController's GET content route resolves through this
  // directly (moduleId is on the URL, unlike the learner's enrollment-scoped
  // equivalent in AssignmentsService, which never sees a moduleId).
  async findModuleOrThrow(ability: AppAbility, moduleId: string, action: CourseAction) {
    const module = await this.prisma.module.findFirst({
      where: { id: moduleId, course: accessibleBy(ability, action).Course },
    });
    if (!module) throw new NotFoundException('Module not found');
    return module;
  }

  async createLesson(ability: AppAbility, moduleId: string, dto: CreateLessonDto) {
    await this.findModuleOrThrow(ability, moduleId, 'update');
    return this.prisma.lesson.create({
      data: { moduleId, ...dto, sortOrder: dto.sortOrder ?? 0 },
      include: { blocks: true },
    });
  }

  async updateLesson(ability: AppAbility, moduleId: string, lessonId: string, dto: UpdateLessonDto) {
    await this.findModuleOrThrow(ability, moduleId, 'update');
    const lesson = await this.prisma.lesson.findFirst({ where: { id: lessonId, moduleId } });
    if (!lesson) throw new NotFoundException('Lesson not found');
    await this.markReviewed(lesson);
    return this.prisma.lesson.update({ where: { id: lessonId }, data: dto });
  }

  // The first edit of an AI-written lesson counts as a person reviewing it.
  // Also bumps the course so the studio's "edited ... ago" stays right.
  private async markReviewed(lesson: { id: string; moduleId: string }) {
    await this.prisma.lesson.updateMany({ where: { id: lesson.id, aiWritten: true, reviewedAt: null }, data: { reviewedAt: new Date() } });
    const module = await this.prisma.module.findUnique({ where: { id: lesson.moduleId }, select: { courseId: true } });
    if (module) await this.prisma.course.update({ where: { id: module.courseId }, data: { updatedAt: new Date() } });
  }

  async removeLesson(ability: AppAbility, moduleId: string, lessonId: string) {
    await this.findModuleOrThrow(ability, moduleId, 'update');
    const lesson = await this.prisma.lesson.findFirst({
      where: { id: lessonId, moduleId },
      include: { blocks: true },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');
    // The FK cascade deletes the block rows, but not their MinIO objects —
    // those have to be cleaned up explicitly before (or after, doesn't
    // matter here since the DB delete below can't fail on their account)
    // the lesson itself goes.
    await this.prisma.lesson.delete({ where: { id: lessonId } });
    await Promise.all(
      lesson.blocks.filter((b) => b.contentKey).map((b) => this.storage.deleteObject(b.contentKey!)),
    );
  }

  // Same shape and same cross-course-leak guard as reorderModules above,
  // scoped one level down.
  async reorderLessons(ability: AppAbility, moduleId: string, dto: ReorderDto) {
    await this.findModuleOrThrow(ability, moduleId, 'update');
    const lessons = await this.prisma.lesson.findMany({ where: { moduleId }, select: { id: true } });
    const actualIds = new Set(lessons.map((l) => l.id));
    const givenIds = new Set(dto.order);
    if (actualIds.size !== givenIds.size || [...actualIds].some((id) => !givenIds.has(id))) {
      throw new BadRequestException('Reorder list does not match this module\'s lessons');
    }
    await this.prisma.$transaction(
      dto.order.map((id, index) => this.prisma.lesson.update({ where: { id }, data: { sortOrder: index } })),
    );
  }

  // --- Lesson blocks (a lesson's actual content — scoped one level below
  // lessons: module -> course -> ability, same pattern as lessons above) ---

  private async findLessonOrThrow(ability: AppAbility, moduleId: string, lessonId: string, action: CourseAction) {
    await this.findModuleOrThrow(ability, moduleId, action);
    const lesson = await this.prisma.lesson.findFirst({ where: { id: lessonId, moduleId } });
    if (!lesson) throw new NotFoundException('Lesson not found');
    return lesson;
  }

  // An embed block shows a page from another site, so it only accepts addresses on the allow-list.
  private assertEmbedAllowed(type: string, contentUrl: string | null | undefined) {
    if (type === 'embed' && contentUrl && !isAllowedEmbedUrl(contentUrl)) {
      throw apiError(HttpStatus.BAD_REQUEST, 'embed_host_not_allowed', `Embeds can only come from: ${EMBED_HOSTS.join(', ')}. Use https.`);
    }
  }

  private assertContentValid(type: string, contentJson: unknown) {
    const problem = blockContentProblem(type, contentJson);
    if (problem) throw apiError(HttpStatus.BAD_REQUEST, 'block_content_invalid', problem);
  }

  async practiceAnswer(ability: AppAbility, moduleId: string, lessonId: string, blockId: string, dto: AnswerQuestionDto) {
    await this.findLessonOrThrow(ability, moduleId, lessonId, 'update');
    const block = await this.prisma.lessonBlock.findFirst({ where: { id: blockId, lessonId, type: 'practice' } });
    if (!block) throw new NotFoundException('Block not found');
    return practiceFeedback(block.contentJson, dto);
  }

  async createBlock(ability: AppAbility, moduleId: string, lessonId: string, dto: CreateBlockDto) {
    await this.findLessonOrThrow(ability, moduleId, lessonId, 'update');
    this.assertEmbedAllowed(dto.type, dto.contentUrl);
    this.assertContentValid(dto.type, dto.contentJson);
    return this.prisma.lessonBlock.create({
      data: {
        lessonId,
        type: dto.type,
        contentUrl: dto.contentUrl,
        contentJson: dto.contentJson as Prisma.InputJsonValue,
        sortOrder: dto.sortOrder ?? 0,
      },
    });
  }

  async updateBlock(ability: AppAbility, moduleId: string, lessonId: string, blockId: string, dto: UpdateBlockDto) {
    await this.findLessonOrThrow(ability, moduleId, lessonId, 'update');
    const block = await this.prisma.lessonBlock.findFirst({ where: { id: blockId, lessonId } });
    if (!block) throw new NotFoundException('Block not found');
    this.assertEmbedAllowed(dto.type ?? block.type, dto.contentUrl ?? block.contentUrl);
    this.assertContentValid(dto.type ?? block.type, dto.contentJson);
    await this.markReviewed({ id: lessonId, moduleId });

    // Same reasoning as the old per-lesson version: an uploaded object left
    // behind under a changed type would never be reachable again (the
    // player only ever reads contentKey for the block's *current* type).
    const changingType = dto.type !== undefined && dto.type !== block.type;
    const updated = await this.prisma.lessonBlock.update({
      where: { id: blockId },
      data: {
        ...dto,
        contentJson: dto.contentJson as Prisma.InputJsonValue,
        ...(changingType ? { contentKey: null } : {}),
      },
    });
    if (changingType && block.contentKey) await this.storage.deleteObject(block.contentKey);
    return updated;
  }

  async removeBlock(ability: AppAbility, moduleId: string, lessonId: string, blockId: string) {
    await this.findLessonOrThrow(ability, moduleId, lessonId, 'update');
    const block = await this.prisma.lessonBlock.findFirst({ where: { id: blockId, lessonId } });
    if (!block) throw new NotFoundException('Block not found');
    await this.prisma.lessonBlock.delete({ where: { id: blockId } });
    if (block.contentKey) await this.storage.deleteObject(block.contentKey);
  }

  // Same shape and cross-lesson-leak guard as reorderLessons above, scoped
  // one level down.
  async reorderBlocks(ability: AppAbility, moduleId: string, lessonId: string, dto: ReorderDto) {
    await this.findLessonOrThrow(ability, moduleId, lessonId, 'update');
    const blocks = await this.prisma.lessonBlock.findMany({ where: { lessonId }, select: { id: true } });
    const actualIds = new Set(blocks.map((b) => b.id));
    const givenIds = new Set(dto.order);
    if (actualIds.size !== givenIds.size || [...actualIds].some((id) => !givenIds.has(id))) {
      throw new BadRequestException('Reorder list does not match this lesson\'s blocks');
    }
    await this.prisma.$transaction(
      dto.order.map((id, index) => this.prisma.lessonBlock.update({ where: { id }, data: { sortOrder: index } })),
    );
  }

  // Uploaded block media (image/video), same pattern as setThumbnail: only
  // image/video blocks accept it (quiz/text/file content lives elsewhere —
  // file stays a plain external link, out of this phase's scope). The old
  // object is deleted only after the DB row points at the new key.
  async setBlockContent(
    ability: AppAbility,
    moduleId: string,
    lessonId: string,
    blockId: string,
    file: Express.Multer.File,
  ) {
    await this.findLessonOrThrow(ability, moduleId, lessonId, 'update');
    const block = await this.prisma.lessonBlock.findFirst({ where: { id: blockId, lessonId } });
    if (!block) throw new NotFoundException('Block not found');
    if (block.type !== 'image' && block.type !== 'video' && block.type !== 'audio') {
      throw new BadRequestException('Only image, video and audio blocks accept uploaded content');
    }
    const expectedPrefix = `${block.type}/`;
    if (!file.mimetype.startsWith(expectedPrefix)) {
      throw new BadRequestException(`Expected a ${block.type} file`);
    }

    const oldKey = block.contentKey;
    const key = `lessons/${lessonId}/blocks/${blockId}/${randomUUID()}-${file.originalname}`;
    await this.storage.putObject(key, file.buffer, file.mimetype);
    const updated = await this.prisma.lessonBlock.update({ where: { id: blockId }, data: { contentKey: key } });
    if (oldKey) await this.storage.deleteObject(oldKey);
    return updated;
  }

  // Admin/manager builder-preview path only — gated on the same `read`
  // ability as everything else in this service. The learner-facing path is
  // deliberately separate (AssignmentsService.getBlockContentForEnrollment,
  // resolved through enrollment ownership) so this module-scoped route,
  // reachable with org-wide course:read, never becomes the way a learner
  // reads a draft course's content — see the Phase 4/6 draft-visibility
  // notes in PROGRESS.md for why that distinction matters here.
  async getBlockContentStream(ability: AppAbility, moduleId: string, lessonId: string, blockId: string) {
    await this.findLessonOrThrow(ability, moduleId, lessonId, 'read');
    const block = await this.prisma.lessonBlock.findFirst({ where: { id: blockId, lessonId } });
    if (!block) throw new NotFoundException('Block not found');
    if (!block.contentKey) throw new NotFoundException('Block has no uploaded content');
    const [stream, contentType] = await Promise.all([
      this.storage.getObjectStream(block.contentKey),
      this.storage.getContentType(block.contentKey),
    ]);
    return { stream, contentType };
  }
}
