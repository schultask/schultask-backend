import { Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { AnalyticsService } from './analytics.service';
import { RollupService } from './rollup.service';
import { OverviewService } from './overview.service';
import { NamedResultsService } from '../company/named-results.service';
import { OverviewQueryDto } from './dto/overview-query.dto';

type AbilityRequest = { ability: AppAbility };

@Controller('analytics')
@UseGuards(JwtAuthGuard, AbilityGuard)
export class AnalyticsController {
  constructor(
    private readonly analytics: AnalyticsService,
    private readonly rollup: RollupService,
    private readonly overview: OverviewService,
    private readonly named: NamedResultsService,
  ) {}

  @Get('org-overview')
  @CheckAbility('view_org', 'Analytics')
  async orgOverview(@CurrentUser() user: CurrentUserPayload, @Query() query: OverviewQueryDto) {
    return this.overview.overview(user.orgId, query, await this.named.canSee(user.id, user.orgId));
  }

  // Self-scoped by ownership, same as AssignmentsController's /assignments/me
  // — no @CheckAbility, so any authenticated learner can call this for their
  // own dashboard, not just admins/managers (unlike every other route here).
  @Get('me/weekly-activity')
  weeklyActivity(@CurrentUser() user: CurrentUserPayload) {
    return this.analytics.weeklyActivity(user.id);
  }

  @Get('course/:id')
  @CheckAbility('view_org', 'Analytics')
  async courseStats(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.analytics.courseStats(req.ability, id, await this.named.canSee(user.id, user.orgId));
  }

  @Get('course/:id/questions')
  @CheckAbility('view_org', 'Analytics')
  async questionStats(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.analytics.questionStats(req.ability, id, await this.named.canSee(user.id, user.orgId));
  }

  // What learners wrote or chose in survey and essay questions.
  @Get('course/:id/responses')
  @CheckAbility('view_org', 'Analytics')
  async responses(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.analytics.responses(req.ability, id, await this.named.canSee(user.id, user.orgId));
  }

  // Powers the admin dashboard's "Needs attention" list — real overdue
  // assignments, not a gamification feature. See AnalyticsService.needsAttention.
  @Get('needs-attention')
  @CheckAbility('view_org', 'Analytics')
  async needsAttention(@CurrentUser() user: CurrentUserPayload, @Query('limit', new ParseIntPipe({ optional: true })) limit?: number) {
    // A list of named people is a named result (FA3.2.5).
    if (!(await this.named.canSee(user.id, user.orgId))) return [];
    return this.analytics.needsAttention(user.orgId, Math.min(Math.max(limit ?? 10, 1), 50));
  }

  // Manual on-demand recompute, scoped to the caller's own org — the
  // nightly cron is the primary path (RollupService.runNightly), but that
  // means every KPI is empty until the next 2am run. This lets an admin (or
  // this phase's own verification) get real numbers immediately after
  // seeding events, without waiting or touching other orgs' data.
  // Recomputing your own org's derived rollup rows is a reasonable action
  // to gate on the same read permission (`analytics:view_org`) rather than
  // inventing a new write permission for it.
  @Post('rollup')
  @HttpCode(200)
  @CheckAbility('view_org', 'Analytics')
  async triggerRollup(@CurrentUser() user: CurrentUserPayload) {
    await this.rollup.runForOrg(user.orgId, new Date());
    return { ok: true };
  }
}
