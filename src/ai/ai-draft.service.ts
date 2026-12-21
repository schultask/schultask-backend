import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { apiError } from '../common/api-error';
import { courseTreeInclude } from '../assignments/learner-activity';
import { qualityChecks } from '../courses/quality-checks';
import { AI_OUTLINE_QUEUE } from './ai.constants';
import { AiDraftDto } from './dto/ai-draft.dto';
import { DraftContext, LlmService } from './llm.service';
import type { BlockDraft } from './lesson-blocks';
import { AiUsageService } from './ai-usage.service';
import { toSources } from './sources';
import { LessonVersionsService } from '../courses/lesson-versions.service';
import { CourseSnapshotsService } from '../courses/course-snapshots.service';

export const MIN_BRIEF_CHARS = 15;
const FINAL_QUIZ_QUESTIONS = 4;
const FINAL_QUIZ_PASS_MARK = 80;
const LESSON_CONCURRENCY = 3;
const FAILED_MESSAGE = 'The AI service did not answer. Your brief is saved.';

// 'outline' stops after the outline for the author to approve, and 'write' writes the lessons of an approved outline.
export type DraftMode = 'full' | 'outline' | 'write';
export type DraftJobData = { orgId: string; courseId: string; userId: string; moduleCount: number; ctx: Omit<DraftContext, 'sourceText' | 'sourceDocs'>; attachmentIds: string[]; mode?: DraftMode };

type LessonState = 'queued' | 'writing' | 'ready' | 'failed';
type StageKey = 'reading_brief' | 'outlining' | 'writing_lessons' | 'creating_quiz' | 'checking';
export type DraftProgress = { progressPct: number; etaSeconds: number | null; stages: { key: StageKey; state: string; detail: string | null }[]; outline: OutlineModule[] };
type OutlineModule = { moduleId: string | null; title: string; state: LessonState; lessons: { lessonId: string | null; title: string; state: LessonState }[] };

// Starts the studio's "describe a course" job and runs it: outline, then the
// lessons a few at a time, then the final quiz. Everything the job writes is
// saved as soon as it exists, and each poll reads the progress the job keeps
// on itself, so a closed tab loses nothing and one failed lesson costs one lesson.
@Injectable()
export class AiDraftService {
  private readonly logger = new Logger(AiDraftService.name);
  private readonly running = new Map<string, AbortController>();

  constructor(
    @InjectQueue(AI_OUTLINE_QUEUE) private readonly queue: Queue,
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
    private readonly usage: AiUsageService,
    private readonly versions: LessonVersionsService,
    private readonly snapshots: CourseSnapshotsService,
  ) {}

  async start(user: { id: string; orgId: string }, dto: AiDraftDto) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: user.orgId }, select: { aiDraftingEnabled: true, aiUploadedDocumentsAllowed: true } });
    if (!org.aiDraftingEnabled) throw new ForbiddenException('AI drafting is switched off for this company');

    const brief = dto.brief.trim().replace(/\s+/g, ' ');
    if (brief.length < MIN_BRIEF_CHARS) throw apiError(400, 'brief_too_short', 'Add a bit more detail so the draft fits your team.');
    const attachmentIds = [...new Set(dto.attachmentIds)];
    if (attachmentIds.length > 0) {
      if (!org.aiUploadedDocumentsAllowed) throw new ForbiddenException('Sending uploaded documents to the AI is switched off for this company');
      const found = await this.prisma.aiAttachment.count({ where: { id: { in: attachmentIds }, orgId: user.orgId } });
      if (found !== attachmentIds.length) throw apiError(400, 'attachment_not_found', 'One of the attached files is no longer available. Attach it again.');
    }

    await this.usage.consume(user.orgId, 'draft');
    const course = await this.prisma.course.create({
      data: { orgId: user.orgId, createdBy: user.id, title: brief.slice(0, 80), description: brief, aiGenerated: true, languages: [dto.language] },
    });
    await this.prisma.aiDraftLog.create({ data: { orgId: user.orgId, courseId: course.id, courseTitle: course.title, createdBy: user.id } });
    const data: DraftJobData = {
      orgId: user.orgId,
      courseId: course.id,
      userId: user.id,
      moduleCount: dto.moduleCount,
      ctx: { brief, audience: dto.audience?.trim() || 'All employees', language: dto.language, tone: dto.tone },
      attachmentIds,
      mode: dto.reviewOutline ? 'outline' : 'full',
    };
    const job = await this.queue.add('draft', data, { removeOnComplete: { age: 86400 }, removeOnFail: { age: 86400 } });
    await this.prisma.course.update({ where: { id: course.id }, data: { aiJobId: job.id } });
    return { jobId: job.id, courseId: course.id };
  }

  // The documents a course was written from, as the AI reads them. Empty when it was written from a brief alone.
  async sourcesOf(courseId: string): Promise<{ sourceText: string; sourceDocs: { name: string; text: string }[] }> {
    const docs = await this.prisma.aiAttachment.findMany({ where: { courseId }, orderBy: { createdAt: 'asc' }, select: { filename: true, text: true } });
    return toSources(docs);
  }

  // Writes the lessons of an outline the author has approved. The brief and the documents were kept for this.
  async writeApproved(user: { id: string; orgId: string }, courseId: string) {
    const course = await this.prisma.course.findFirst({ where: { id: courseId, orgId: user.orgId }, select: { status: true, aiJobId: true, aiDraft: true } });
    if (!course) throw apiError(404, 'course_not_found', 'Course not found');
    const saved = course.aiDraft as Pick<DraftJobData, 'ctx' | 'moduleCount' | 'attachmentIds'> | null;
    if (!saved || course.status !== 'draft') throw apiError(409, 'no_outline_waiting', 'This course has no outline waiting to be written.');
    if (course.aiJobId) throw apiError(409, 'draft_running', 'The AI is already writing this course.');
    const data: DraftJobData = { orgId: user.orgId, courseId, userId: user.id, moduleCount: saved.moduleCount, ctx: saved.ctx, attachmentIds: saved.attachmentIds, mode: 'write' };
    const job = await this.queue.add('draft', data, { removeOnComplete: { age: 86400 }, removeOnFail: { age: 86400 } });
    await this.prisma.course.update({ where: { id: courseId }, data: { aiJobId: job.id } });
    return { jobId: job.id, courseId };
  }

  // Drafts an existing, unpublished course again. The job clears the old modules first, so the course is only
  // handed over when nobody is working on it and no learner has met it.
  async restart(user: { id: string; orgId: string }, courseId: string, request?: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: user.orgId }, select: { aiDraftingEnabled: true } });
    if (!org.aiDraftingEnabled) throw new ForbiddenException('AI drafting is switched off for this company');
    const course = await this.prisma.course.findFirst({ where: { id: courseId, orgId: user.orgId }, select: { id: true, title: true, description: true, status: true, aiJobId: true, languages: true, _count: { select: { modules: true } } } });
    if (!course) throw apiError(404, 'course_not_found', 'Course not found');
    if (course.status !== 'draft') throw apiError(409, 'course_published', 'A published course cannot be written again. Unpublish it first.');
    if (course.aiJobId) throw apiError(409, 'draft_running', 'The AI is already writing this course.');
    const enrolled = await this.prisma.enrollment.count({ where: { courseId } });
    if (enrolled > 0) throw apiError(409, 'course_has_learners', 'People already started this course. Duplicate it and write the copy again.');

    await this.usage.consume(user.orgId, 'draft');
    await this.prisma.aiDraftLog.create({ data: { orgId: user.orgId, courseId, courseTitle: course.title, createdBy: user.id } });
    // The job deletes the modules when it starts. The author can still get this outline back.
    await this.snapshots.snapshot(courseId, 'ai_regenerate');
    const brief = [course.description ?? course.title, request].filter(Boolean).join('\n');
    const data: DraftJobData = {
      orgId: user.orgId,
      courseId,
      userId: user.id,
      moduleCount: Math.min(Math.max(course._count.modules, 1), 8),
      ctx: { brief, audience: 'All employees', language: course.languages[0] === 'en' ? 'en' : 'de', tone: 'neutral' },
      attachmentIds: (await this.prisma.aiAttachment.findMany({ where: { courseId, orgId: user.orgId }, select: { id: true } })).map((a) => a.id),
    };
    const job = await this.queue.add('draft', data, { removeOnComplete: { age: 86400 }, removeOnFail: { age: 86400 } });
    await this.prisma.course.update({ where: { id: courseId }, data: { aiJobId: job.id } });
    return { jobId: job.id, courseId };
  }

  // True when the job was running here and has been told to stop.
  cancel(jobId: string) {
    const controller = this.running.get(jobId);
    controller?.abort();
    return !!controller;
  }

  async run(job: Job<DraftJobData>) {
    const { orgId, courseId, ctx, moduleCount, attachmentIds, mode = 'full' } = job.data;
    let succeeded = false;
    const controller = new AbortController();
    const signal = controller.signal;
    this.running.set(job.id!, controller);

    const stages = new Map<StageKey, { state: 'waiting' | 'active' | 'done'; detail: string | null }>(
      (['reading_brief', 'outlining', 'writing_lessons', 'creating_quiz', 'checking'] as StageKey[]).map((k) => [k, { state: 'waiting', detail: null }]),
    );
    let outline: OutlineModule[] = [];
    let progressPct = 0;
    let etaSeconds: number | null = null;
    const stage = (key: StageKey, state: 'active' | 'done', detail: string | null = null) => stages.set(key, { state, detail });
    const publish = () =>
      job.updateProgress({
        progressPct,
        etaSeconds,
        stages: [...stages].map(([key, s]) => ({ key, ...s })),
        outline,
      });

    try {
      // start() made the course empty, so modules here are from an attempt that was interrupted (a restart) and is now re-run.
      // An approved outline is the author's own work and is never cleared.
      if (mode !== 'write') await this.prisma.module.deleteMany({ where: { courseId } });
      stage('reading_brief', 'active');
      await publish();
      const attachments = await this.prisma.aiAttachment.findMany({ where: { id: { in: attachmentIds }, orgId }, select: { text: true, filename: true } });
      const full: DraftContext = { ...ctx, sourceText: attachments.map((a) => a.text).join('\n\n'), sourceDocs: attachments.map((a) => ({ name: a.filename, text: a.text })) };
      stage('reading_brief', 'done');
      progressPct = 5;

      let title: string;
      let created: { id: string; title: string; lessons: { id: string; title: string }[] }[];
      let quizLessonId: string | null;
      if (mode === 'write') {
        // The author may have renamed, moved, added or removed lessons. What is in the course now is what gets written.
        const course = await this.prisma.course.findUniqueOrThrow({
          where: { id: courseId },
          select: { title: true, modules: { orderBy: { sortOrder: 'asc' }, select: { id: true, title: true, lessons: { orderBy: { sortOrder: 'asc' }, select: { id: true, title: true, blocks: { select: { type: true } } } } } } },
        });
        title = course.title;
        created = course.modules;
        quizLessonId = course.modules.flatMap((m) => m.lessons).find((l) => l.blocks.some((b) => b.type === 'quiz'))?.id ?? null;
        stage('outlining', 'done');
      } else {
        stage('outlining', 'active');
        await publish();
        let drafted;
        try {
          drafted = await this.llm.draftOutline(full, moduleCount, signal);
        } catch (err) {
          this.throwIfCancelled(signal);
          this.logger.warn(`Outline failed for course ${courseId}: ${(err as Error).message}`);
          throw new Error(FAILED_MESSAGE);
        }
        title = drafted.title.trim().slice(0, 120);
        created = await this.saveOutline(courseId, title, drafted.modules.slice(0, moduleCount));
        quizLessonId = created.at(-1)?.lessons.at(-1)?.id ?? null;
      }
      outline = created.map((m) => ({
        moduleId: m.id,
        title: m.title,
        state: 'queued',
        lessons: m.lessons.map((l) => ({ lessonId: l.id, title: l.title, state: 'queued' })),
      }));
      const lessonCount = outline.reduce((sum, m) => sum + m.lessons.length, 0);
      stage('outlining', 'done', `${outline.length} modules and ${lessonCount} lessons`);
      progressPct = 15;
      await publish();

      if (mode === 'outline') {
        // Keep what the lessons will need. The author changes the outline, then asks for the lessons.
        await this.prisma.course.update({ where: { id: courseId }, data: { aiDraft: { ctx, moduleCount, attachmentIds } as unknown as Prisma.InputJsonValue } });
        progressPct = 100;
        await publish();
        return { courseId };
      }

      // The final quiz is not written like the other lessons.
      const quizLesson = outline.flatMap((m) => m.lessons).find((l) => l.lessonId === quizLessonId);
      const tasks = outline.flatMap((m) => m.lessons.filter((l) => l !== quizLesson).map((l) => ({ module: m, lesson: l })));
      const titles = tasks.map((t) => t.lesson.title);
      const texts: string[] = [];
      const startedAt = Date.now();
      let finished = 0;
      let next = 0;
      stage('writing_lessons', 'active', `lesson 1 of ${tasks.length}`);
      const writer = async () => {
        while (next < tasks.length) {
          signal.throwIfAborted();
          const taskIndex = next++;
          const { module, lesson } = tasks[taskIndex];
          lesson.state = 'writing';
          module.state = 'writing';
          await publish();
          try {
            const written = await this.llm.writeLesson(full, title, module.title, lesson.title, titles, signal);
            await this.saveLesson(lesson.lessonId!, written.blocks, written.estimatedMinutes);
            texts[taskIndex] = `Lesson ${taskIndex + 1}: ${lesson.title}\n${written.text}`;
            lesson.state = 'ready';
          } catch (err) {
            this.throwIfCancelled(signal);
            this.logger.warn(`Lesson "${lesson.title}" failed in course ${courseId}: ${(err as Error).message}`);
            lesson.state = 'failed';
          }
          finished++;
          if (module.lessons.every((l) => l === quizLesson || l.state === 'ready' || l.state === 'failed')) module.state = 'ready';
          progressPct = 15 + Math.round((70 * finished) / tasks.length);
          etaSeconds = Math.round(((Date.now() - startedAt) / finished / 1000) * (tasks.length - finished));
          stage('writing_lessons', 'active', `lesson ${Math.min(finished + 1, tasks.length)} of ${tasks.length}`);
          await publish();
        }
      };
      await Promise.all(Array.from({ length: Math.min(LESSON_CONCURRENCY, tasks.length) }, writer));
      stage('writing_lessons', 'done', `${tasks.length} lessons`);

      stage('creating_quiz', 'active');
      if (quizLesson) {
        quizLesson.state = 'writing';
        progressPct = 88;
        etaSeconds = null;
        await publish();
        try {
          const written = await this.llm.writeQuiz(full, title, texts.filter(Boolean), FINAL_QUIZ_QUESTIONS, signal);
          // The model names the lesson a question tests by its number. Stored as the lesson id, so the course can check coverage.
          const questions = written.map(({ lessonNumber, ...q }) => (lessonNumber !== undefined && tasks[lessonNumber - 1] ? { ...q, lessonId: tasks[lessonNumber - 1].lesson.lessonId } : q));
          await this.saveQuiz(quizLesson.lessonId!, questions);
          quizLesson.state = 'ready';
        } catch (err) {
          this.throwIfCancelled(signal);
          this.logger.warn(`Quiz failed in course ${courseId}: ${(err as Error).message}`);
          quizLesson.state = 'failed';
        }
      }
      outline.forEach((m) => (m.state = 'ready'));
      stage('creating_quiz', 'done');

      stage('checking', 'active');
      progressPct = 95;
      await publish();
      // A second reading as a strict reviewer. It only adds notes, so a failure here costs nothing.
      try {
        const found = await this.llm.reviewLessons(full, title, texts.filter(Boolean), tasks.length, signal);
        // The model names a lesson by the number in its label, which is its place in the course. A lesson that failed to write has no text.
        await this.saveNotes(found.filter((n) => texts[n.lessonNumber - 1]).map((n) => ({ lessonId: tasks[n.lessonNumber - 1].lesson.lessonId!, note: n.note })));
      } catch (err) {
        this.throwIfCancelled(signal);
        this.logger.warn(`Review failed in course ${courseId}: ${(err as Error).message}`);
      }
      const tree = await this.prisma.course.findUniqueOrThrow({ where: { id: courseId }, include: courseTreeInclude });
      const notes = qualityChecks(tree).filter((c) => c.severity !== 'ok').length;
      stage('checking', 'done', notes > 0 ? `${notes} ${notes === 1 ? 'note' : 'notes'} to review` : null);
      progressPct = 100;
      etaSeconds = 0;
      await publish();
      if (mode === 'write') await this.prisma.course.update({ where: { id: courseId }, data: { aiDraft: Prisma.DbNull } });
      succeeded = true;
      return { courseId };
    } catch (err) {
      this.throwIfCancelled(signal);
      throw err;
    } finally {
      this.running.delete(job.id!);
      await this.clearRunning(courseId, job.id);
      // The documents stay with the course, for the lessons of an approved outline and for any regenerate later.
      await this.prisma.aiAttachment.updateMany({ where: { id: { in: attachmentIds }, orgId }, data: { courseId } });
    }
  }

  // Also used when a job is declared failed without running its own cleanup (stalled too often).
  clearRunning(courseId: string, jobId: string | undefined) {
    return this.prisma.course.updateMany({ where: { id: courseId, aiJobId: jobId }, data: { aiJobId: null } });
  }

  private throwIfCancelled(signal: AbortSignal) {
    if (signal.aborted) throw new UnrecoverableError('Cancelled');
  }

  private async saveOutline(courseId: string, title: string, modules: { title: string; lessons: string[] }[]) {
    const course = await this.prisma.course.update({
      where: { id: courseId },
      data: {
        title,
        modules: {
          create: modules.map((module, mi) => ({
            title: module.title.trim().slice(0, 200),
            sortOrder: mi,
            lessons: {
              create: [
                ...module.lessons.slice(0, 6).map((lesson, li) => ({
                  title: lesson.trim().slice(0, 200),
                  sortOrder: li,
                  blocks: { create: [{ type: 'text' as const, contentJson: { body: '' }, sortOrder: 0 }] },
                })),
                ...(mi === modules.length - 1
                  ? [
                      {
                        title: 'Final quiz',
                        sortOrder: 99,
                        blocks: { create: [{ type: 'quiz' as const, contentJson: { passingScorePct: FINAL_QUIZ_PASS_MARK, questions: [] }, sortOrder: 0 }] },
                      },
                    ]
                  : []),
              ],
            },
          })),
        },
      },
      include: { modules: { orderBy: { sortOrder: 'asc' }, include: { lessons: { orderBy: { sortOrder: 'asc' } } } } },
    });
    return course.modules;
  }

  // The drafted lesson replaces the empty placeholder block the outline step created.
  async saveLesson(lessonId: string, blocks: BlockDraft[], minutes: number) {
    // What the lesson held before is kept, so a rewrite never costs an author their text.
    await this.versions.snapshot(lessonId, 'ai_write');
    await this.prisma.$transaction([
      this.prisma.lessonBlock.deleteMany({ where: { lessonId } }),
      this.prisma.lessonBlock.createMany({ data: blocks.map((block, sortOrder) => ({ lessonId, type: block.type, contentJson: block.contentJson as Prisma.InputJsonValue, sortOrder })) }),
      // A rewritten lesson is no longer what the reviewer read.
      this.prisma.lesson.update({ where: { id: lessonId }, data: { aiWritten: true, durationMinutes: minutes, aiNotes: Prisma.DbNull } }),
    ]);
  }

  private async saveNotes(notes: { lessonId: string; note: string }[]) {
    const byLesson = new Map<string, string[]>();
    for (const { lessonId, note } of notes) byLesson.set(lessonId, [...(byLesson.get(lessonId) ?? []), note]);
    await this.prisma.$transaction([...byLesson].map(([id, list]) => this.prisma.lesson.update({ where: { id }, data: { aiNotes: list } })));
  }

  private async saveQuiz(lessonId: string, questions: Record<string, unknown>[]) {
    const content = { passingScorePct: FINAL_QUIZ_PASS_MARK, questions };
    await this.prisma.$transaction([
      this.prisma.lessonBlock.updateMany({ where: { lessonId, type: 'quiz' }, data: { contentJson: content as Prisma.InputJsonValue } }),
      this.prisma.lesson.update({ where: { id: lessonId }, data: { aiWritten: true, durationMinutes: Math.max(questions.length, 2) } }),
    ]);
  }
}
