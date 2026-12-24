import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { CoursesService } from '../courses/courses.service';
import { LessonVersionsService } from '../courses/lesson-versions.service';
import { PrismaService } from '../prisma/prisma.service';
import { AI_OUTLINE_QUEUE } from './ai.constants';
import { GenerateOutlineDto } from './dto/generate-outline.dto';
import { ChatDto } from './dto/chat.dto';
import { SuggestLessonDto } from './dto/suggest-lesson.dto';
import { apiError } from '../common/api-error';
import { GenerateOutlineJobData } from './ai-outline.processor';
import { AiDraftService, DraftProgress } from './ai-draft.service';
import { AiAttachmentsService, MAX_ATTACHMENT_BYTES } from './ai-attachments.service';
import { LlmService } from './llm.service';
import { lessonAsHtml, lessonText } from './lesson-blocks';
import { Prisma } from '@prisma/client';
import { RegenerateDto } from './dto/regenerate.dto';
import { blockContentProblem } from '../courses/block-content';import { ChatAgentService } from './agent/chat-agent.service';
import { AiUsageService } from './ai-usage.service';
import type { Response } from 'express';

type AbilityRequest = { ability: AppAbility };

@Controller('ai')
@UseGuards(JwtAuthGuard, AbilityGuard)
export class AiController {
  constructor(
    @InjectQueue(AI_OUTLINE_QUEUE) private readonly queue: Queue<GenerateOutlineJobData>,
    private readonly courses: CoursesService,
    private readonly llm: LlmService,
    private readonly prisma: PrismaService,
    private readonly drafts: AiDraftService,
    private readonly attachments: AiAttachmentsService,
    private readonly usage: AiUsageService,
    private readonly chatAgent: ChatAgentService,
    private readonly versions: LessonVersionsService,
  ) {}

  // The company can switch AI drafting off (Data & privacy settings).
  private async assertDraftingEnabled(orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { aiDraftingEnabled: true } });
    if (!org.aiDraftingEnabled) throw new ForbiddenException('AI drafting is switched off for this company');
  }

  private async assertUploadsAllowed(orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { aiUploadedDocumentsAllowed: true } });
    if (!org.aiUploadedDocumentsAllowed) throw new ForbiddenException('Sending uploaded documents to the AI is switched off for this company');
  }

  // @CheckAbility populates req.ability (AbilityGuard is a no-op without a
  // decorator — see its source); findCourseOrThrow then does the real,
  // instance-scoped check (is this specific course this admin's org?), the
  // same two-step pattern courses.controller.ts's own update route uses.
  @Post('generate-outline')
  @CheckAbility('update', 'Course')
  async generateOutline(
    @Req() req: AbilityRequest,
    @CurrentUser() user: CurrentUserPayload,
    @Body() dto: GenerateOutlineDto,
  ) {
    await this.assertDraftingEnabled(user.orgId);
    const course = await this.courses.findCourseOrThrow(req.ability, dto.courseId, 'update');
    await this.usage.consume(user.orgId, 'draft');
    await this.prisma.aiDraftLog.create({ data: { orgId: user.orgId, courseId: course.id, courseTitle: course.title, createdBy: user.id } });
    const job = await this.queue.add('generate', {
      orgId: user.orgId,
      courseId: dto.courseId,
      description: dto.description,
      sections: dto.sections,
    });
    return { jobId: job.id };
  }

  // Stateless: the full transcript is sent every call (the page holds the conversation).
  // Authors only: without a permission here any signed-in person, also a learner, could spend the
  // company's AI budget. The answer streams as one JSON event per line (see ChatEvent). Refusals that
  // come before the first byte are normal HTTP errors, so the page handles them as it does for any call.
  @Post('chat')
  @HttpCode(200)
  @CheckAbility('create', 'Course')
  async chat(@CurrentUser() user: CurrentUserPayload, @Body() dto: ChatDto, @Res() res: Response) {
    await this.assertDraftingEnabled(user.orgId);
    const webSearch = dto.tools?.includes('web_search') === true;
    if (webSearch && !(await this.webSearchAllowed(user.orgId))) {
      throw apiError(403, 'web_search_off', 'Web search is switched off for this company.');
    }
    await this.usage.consume(user.orgId, 'chat');

    res.status(200).set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const send = (event: object) => {
      if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
    };
    try {
      await this.chatAgent.reply({ orgId: user.orgId, userId: user.id }, dto.messages, webSearch, send, gone.signal);
    } catch {
      send({ type: 'error', message: 'The AI service did not answer. Try again.' });
    } finally {
      res.end();
    }
  }

  // Web search needs the company switch (off by default) and a search service on the server.
  private async webSearchAllowed(orgId: string) {
    if (!this.chatAgent.availableTools.includes('web_search')) return false;
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { aiWebSearchEnabled: true } });
    return org.aiWebSearchEnabled;
  }

  // What the chat page may offer, so it shows the web search switch only when it can work.
  @Get('capabilities')
  @CheckAbility('create', 'Course')
  async capabilities(@CurrentUser() user: CurrentUserPayload) {
    return { tools: (await this.webSearchAllowed(user.orgId)) ? ['web_search'] : [] };
  }

  // The size check lives in the service (it answers with a code); the
  // interceptor's limit is only a hard stop for much larger bodies.
  // The documents a course was written from. A regenerate reads them again and cites them.
  @Get('courses/:id/sources')
  @CheckAbility('update', 'Course')
  async listSources(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    await this.courses.findCourseOrThrow(req.ability, id, 'update');
    return this.attachments.listFor(user.orgId, id);
  }

  @Post('courses/:id/sources')
  @CheckAbility('update', 'Course')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_ATTACHMENT_BYTES * 2 } }))
  async addSource(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('No file uploaded');
    await this.courses.findCourseOrThrow(req.ability, id, 'update');
    await this.assertDraftingEnabled(user.orgId);
    await this.assertUploadsAllowed(user.orgId);
    return this.attachments.addTo(user, id, file);
  }

  @Delete('courses/:id/sources/:sourceId')
  @HttpCode(204)
  @CheckAbility('update', 'Course')
  async removeSource(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Param('sourceId') sourceId: string) {
    await this.courses.findCourseOrThrow(req.ability, id, 'update');
    await this.attachments.removeFrom(user.orgId, id, sourceId);
  }

  @Post('attachments')
  @CheckAbility('create', 'Course')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_ATTACHMENT_BYTES * 2 } }))
  async addAttachment(@CurrentUser() user: CurrentUserPayload, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('No file uploaded');
    await this.assertDraftingEnabled(user.orgId);
    await this.assertUploadsAllowed(user.orgId);
    return this.attachments.add(user, file);
  }

  // Returns a proposal and writes nothing: the author applies it with the
  // normal block update when they accept it.
  @Post('lessons/:id/suggest')
  @CheckAbility('update', 'Course')
  async suggest(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Body() dto: SuggestLessonDto) {
    await this.assertDraftingEnabled(user.orgId);
    const lesson = await this.prisma.lesson.findFirst({
      where: { id, module: { course: { orgId: user.orgId } } },
      include: { module: { select: { courseId: true } }, blocks: { where: { type: 'text' }, orderBy: { sortOrder: 'asc' }, take: 1 } },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');
    await this.courses.findCourseOrThrow(req.ability, lesson.module.courseId, 'update');
    const body = (lesson.blocks[0]?.contentJson as { body?: string } | null)?.body?.trim();
    if (!body) throw new BadRequestException('This lesson has no text to work on');
    await this.usage.consume(user.orgId, 'suggest');
    try {
      const suggestion = await this.llm.suggestLesson(dto.action, body);
      return { action: dto.action, proposedBodyHtml: suggestion.bodyHtml, estimatedMinutes: suggestion.estimatedMinutes };
    } catch {
      throw apiError(502, 'ai_unavailable', 'The AI service did not answer. Try again.');
    }
  }

  // Writes one lesson the draft job could not write (it stays empty and marked "needs attention").
  // Like suggest, it returns a proposal and writes nothing. It uses the course brief; the audience,
  // tone and attached documents of the first run are not kept, so they fall back to neutral values.
  @Post('lessons/:id/write')
  @CheckAbility('update', 'Course')
  async write(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    await this.assertDraftingEnabled(user.orgId);
    const lesson = await this.prisma.lesson.findFirst({
      where: { id, module: { course: { orgId: user.orgId } } },
      include: {
        module: { select: { title: true, course: { select: { id: true, title: true, description: true, languages: true, modules: { select: { lessons: { select: { title: true } } } } } } } },
        blocks: { where: { type: 'text' }, orderBy: { sortOrder: 'asc' }, take: 1 },
      },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');
    const course = lesson.module.course;
    await this.courses.findCourseOrThrow(req.ability, course.id, 'update');
    const block = lesson.blocks[0];
    if (!block) throw new BadRequestException('This lesson has no text block to write into');
    if ((block.contentJson as { body?: string } | null)?.body?.trim()) throw new BadRequestException('This lesson already has text. Use the edit actions instead.');
    await this.usage.consume(user.orgId, 'suggest');
    const language = course.languages[0] === 'en' ? 'en' : 'de';
    const titles = course.modules.flatMap((m) => m.lessons.map((l) => l.title));
    try {
      const written = await this.llm.writeLesson({ brief: course.description ?? course.title, audience: 'employees', language, tone: 'neutral', ...(await this.drafts.sourcesOf(course.id)) }, course.title, lesson.module.title, lesson.title, titles);
      return { action: 'write', proposedBodyHtml: lessonAsHtml(written.blocks), estimatedMinutes: written.estimatedMinutes };
    } catch {
      throw apiError(502, 'ai_unavailable', 'The AI service did not answer. Try again.');
    }
  }

  // FA1.2.5: AI output is never published by itself. A regenerate saves straight into the course, so it
  // is only for drafts.
  private async assertStillDraft(ability: AppAbility, courseId: string) {
    const course = await this.courses.findCourseOrThrow(ability, courseId, 'update');
    if (course.status !== 'draft') throw apiError(409, 'course_published', 'A published course cannot be written again by AI. Edit it, or make a new course.');
  }

  // Writes a lesson again and replaces its blocks. The page asks the author first, because edits to the old blocks are lost.
  @Post('lessons/:id/regenerate')
  @CheckAbility('update', 'Course')
  async regenerateLesson(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Body() dto: RegenerateDto) {
    await this.assertDraftingEnabled(user.orgId);
    const lesson = await this.prisma.lesson.findFirst({
      where: { id, module: { course: { orgId: user.orgId } } },
      include: {
        blocks: { select: { type: true } },
        module: { select: { title: true, course: { select: { id: true, title: true, description: true, languages: true, modules: { select: { lessons: { select: { title: true } } } } } } } },
      },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');
    const course = lesson.module.course;
    await this.assertStillDraft(req.ability, course.id);
    if (lesson.blocks.some((b) => b.type === 'quiz')) throw apiError(400, 'lesson_is_quiz', 'This lesson is a quiz. Regenerate its quiz block instead.');
    await this.usage.consume(user.orgId, 'suggest');
    const titles = course.modules.flatMap((m) => m.lessons.map((l) => l.title));
    try {
      const written = await this.llm.writeLesson(await this.contextOf(course), course.title, lesson.module.title, lesson.title, titles, undefined, dto.instruction?.trim());
      await this.drafts.saveLesson(id, written.blocks, written.estimatedMinutes);
    } catch {
      throw apiError(502, 'ai_unavailable', 'The AI service did not answer. Try again.');
    }
    return this.prisma.lessonBlock.findMany({ where: { lessonId: id }, orderBy: { sortOrder: 'asc' } });
  }

  // Writes one block again in place. Blocks the AI cannot write (video, file, image...) are refused.
  @Post('blocks/:id/regenerate')
  @CheckAbility('update', 'Course')
  async regenerateBlock(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Body() dto: RegenerateDto) {
    await this.assertDraftingEnabled(user.orgId);
    const block = await this.prisma.lessonBlock.findFirst({
      where: { id, lesson: { module: { course: { orgId: user.orgId } } } },
      include: { lesson: { select: { title: true, blocks: { orderBy: { sortOrder: 'asc' } }, module: { select: { course: { select: { id: true, title: true, description: true, languages: true, modules: { select: { lessons: { select: { blocks: { select: { type: true, contentJson: true } } } } } } } } } } } } },
    });
    if (!block) throw new NotFoundException('Block not found');
    const course = block.lesson.module.course;
    await this.assertStillDraft(req.ability, course.id);
    const current = (block.contentJson ?? {}) as Record<string, unknown>;
    // A quiz is written from the whole course, any other block from the rest of its lesson.
    const source = block.type === 'quiz' ? course.modules.flatMap((m) => m.lessons.flatMap((l) => l.blocks)) : block.lesson.blocks.filter((b) => b.id !== id);
    const text = lessonText(source.filter((b) => b.type === 'text' || b.type === 'interactive').map((b) => ({ type: b.type as 'text' | 'interactive', contentJson: (b.contentJson ?? {}) as Record<string, unknown> })));
    await this.usage.consume(user.orgId, 'suggest');
    let content: Record<string, unknown> | null;
    try {
      content = await this.llm.rewriteBlock(await this.contextOf(course), { course: course.title, lesson: block.lesson.title, lessonText: text, type: block.type, current, request: dto.instruction?.trim() });
    } catch {
      throw apiError(502, 'ai_unavailable', 'The AI service did not answer. Try again.');
    }
    if (!content || blockContentProblem(block.type, content)) throw apiError(400, 'block_not_regenerable', 'The AI cannot write this kind of block.');
    await this.versions.snapshot(block.lessonId, 'ai_block');
    return this.prisma.lessonBlock.update({ where: { id }, data: { contentJson: content as Prisma.InputJsonValue } });
  }

  // Runs the course draft again on an unpublished course, from the brief it was made with. The old modules are replaced.
  @Post('courses/:id/regenerate')
  @CheckAbility('update', 'Course')
  async regenerateCourse(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Body() dto: RegenerateDto) {
    await this.courses.findCourseOrThrow(req.ability, id, 'update');
    return this.drafts.restart(user, id, dto.instruction?.trim());
  }

  // The brief, plus the documents the course was written from, so a rewrite keeps to them and can cite them.
  private async contextOf(course: { id: string; title: string; description: string | null; languages: string[] }) {
    return { brief: course.description ?? course.title, audience: 'employees', language: course.languages[0] === 'en' ? ('en' as const) : ('de' as const), tone: 'neutral' as const, ...(await this.drafts.sourcesOf(course.id)) };
  }

  // This month's AI requests against the company's limit (FA1.2.9).
  @Get('usage')
  @CheckAbility('read', 'Company')
  getUsage(@CurrentUser() user: CurrentUserPayload) {
    return this.usage.summary(user.orgId);
  }

  @Get('jobs/:id')
  @CheckAbility('create', 'Course')
  async getJob(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    const job = await this.queue.getJob(id);
    // Job ids are sequential, not secrets — this is what turns a guessed
    // id from another org into a 404 instead of a cross-org status leak,
    // the same pattern findCourseOrThrow uses for every other resource.
    if (!job || job.data.orgId !== user.orgId) throw new NotFoundException('Job not found');

    const state = await job.getState();
    const status = state === 'completed' || state === 'failed' || state === 'active' ? state : 'waiting';
    // 'generate' jobs report a number (or nothing); 'draft' jobs report the studio progress object.
    const progress = typeof job.progress === 'object' && job.progress !== null ? (job.progress as Partial<DraftProgress>) : {};
    return {
      status,
      courseId: job.data.courseId,
      error: job.failedReason ?? null,
      progressPct: progress.progressPct ?? (status === 'completed' ? 100 : 0),
      etaSeconds: progress.etaSeconds ?? null,
      stages: progress.stages ?? [],
      outline: progress.outline ?? [],
    };
  }

  // A running draft stops between steps; one that has not started is removed.
  // What was already written stays as a draft course.
  @Post('jobs/:id/cancel')
  @HttpCode(204)
  @CheckAbility('create', 'Course')
  async cancelJob(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    const job = await this.queue.getJob(id);
    if (!job || job.data.orgId !== user.orgId) throw new NotFoundException('Job not found');
    const state = await job.getState();
    if (state === 'active') this.drafts.cancel(id);
    else if (state === 'waiting' || state === 'delayed' || state === 'prioritized') await job.remove();
    await this.prisma.course.updateMany({ where: { id: job.data.courseId, orgId: user.orgId, aiJobId: id }, data: { aiJobId: null } });
  }
}
