import { assertAiAllowed } from '../courses/course-lock';
import { NotFoundException } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { LlmService } from './llm.service';
import { AI_OUTLINE_QUEUE } from './ai.constants';
import { GenerateOutlineSectionDto } from './dto/generate-outline.dto';
import { AiDraftService, DraftJobData } from './ai-draft.service';

export type GenerateOutlineJobData = {
  orgId: string;
  courseId: string;
  description?: string;
  sections?: GenerateOutlineSectionDto[];
};

export type GenerateOutlineJobResult = { courseId: string };

// Appends generated modules to an existing course — it no longer creates
// one. The course-builder's "AI Generator" card and the AI Authoring flow
// both always operate on a course that already exists (created first via
// the plain POST /courses path), matching elearnio's own KI Generator,
// which runs inside a course rather than forking before one exists.
@Processor(AI_OUTLINE_QUEUE, { concurrency: 3 })
export class AiOutlineProcessor extends WorkerHost {
  constructor(
    private readonly llm: LlmService,
    private readonly prisma: PrismaService,
    private readonly draft: AiDraftService,
  ) {
    super();
  }

  // One queue, two kinds of job: 'draft' (Course Studio) and 'generate' (the builder's outline generator).
  async process(job: Job<GenerateOutlineJobData | DraftJobData>): Promise<GenerateOutlineJobResult> {
    if (job.name === 'draft') return this.draft.run(job as Job<DraftJobData>);
    return this.generate(job as Job<GenerateOutlineJobData>);
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job<GenerateOutlineJobData | DraftJobData> | undefined) {
    if (job?.name === 'draft') await this.draft.clearRunning(job.data.courseId, job.id);
  }

  private async generate(job: Job<GenerateOutlineJobData>): Promise<GenerateOutlineJobResult> {
    const { orgId, courseId, description, sections } = job.data;
    // orgId is the queue-level cross-org boundary — matches every other
    // job/analytics path that scopes off the JWT's orgId, not a request param.
    const course = await this.prisma.course.findFirst({
      where: { id: courseId, orgId },
      include: { modules: true },
    });
    if (!course) throw new NotFoundException('Course not found');
    assertAiAllowed(course);

    const outline = await this.llm.generateOutline(course.title, description, sections);
    // Again after the slow model call: the course may have been published meanwhile.
    assertAiAllowed(await this.prisma.course.findUniqueOrThrow({ where: { id: courseId } }));
    const sortOrderOffset = course.modules.length;

    await this.prisma.course.update({
      where: { id: courseId },
      data: {
        aiGenerated: true,
        modules: {
          create: outline.modules.map((module, moduleIndex) => ({
            title: module.title,
            sortOrder: sortOrderOffset + moduleIndex,
            lessons: {
              create: module.lessons.map((lesson, lessonIndex) => ({
                title: lesson.title,
                sortOrder: lessonIndex,
                durationMinutes: lesson.estimatedMinutes,
                blocks: {
                  create: lesson.blocks.map((block, blockIndex) => ({ type: block.type, contentJson: block.contentJson as Prisma.InputJsonValue, sortOrder: blockIndex })),
                },
              })),
            },
          })),
        },
      },
    });

    return { courseId };
  }
}
