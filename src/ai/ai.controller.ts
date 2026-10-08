import { Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { CoursesService } from '../courses/courses.service';
import { PrismaService } from '../prisma/prisma.service';
import { AI_OUTLINE_QUEUE } from './ai.constants';
import { GenerateOutlineDto } from './dto/generate-outline.dto';
import { ChatDto } from './dto/chat.dto';
import { GenerateOutlineJobData } from './ai-outline.processor';
import { AiDraftService, DraftProgress } from './ai-draft.service';
import { OpenAiService } from './openai.service';

type AbilityRequest = { ability: AppAbility };

@Controller('ai')
@UseGuards(JwtAuthGuard, AbilityGuard)
export class AiController {
  constructor(
    @InjectQueue(AI_OUTLINE_QUEUE) private readonly queue: Queue<GenerateOutlineJobData>,
    private readonly courses: CoursesService,
    private readonly openai: OpenAiService,
    private readonly prisma: PrismaService,
    private readonly drafts: AiDraftService,
  ) {}

  // The company can switch AI drafting off (Data & privacy settings).
  private async assertDraftingEnabled(orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { aiDraftingEnabled: true } });
    if (!org.aiDraftingEnabled) throw new ForbiddenException('AI drafting is switched off for this company');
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
    await this.prisma.aiDraftLog.create({ data: { orgId: user.orgId, courseId: course.id, courseTitle: course.title, createdBy: user.id } });
    const job = await this.queue.add('generate', {
      orgId: user.orgId,
      courseId: dto.courseId,
      description: dto.description,
      sections: dto.sections,
    });
    return { jobId: job.id };
  }

  // Stateless — the full transcript is sent every call (the page holds
  // conversation state client-side, see AI Authoring's own comment). No
  // course scoping needed: this is a plain chat completion, not a write.
  @Post('chat')
  async chat(@CurrentUser() user: CurrentUserPayload, @Body() dto: ChatDto) {
    await this.assertDraftingEnabled(user.orgId);
    const reply = await this.openai.chat(dto.messages);
    return { reply };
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
