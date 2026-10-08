import { Body, Controller, Get, HttpCode, NotFoundException, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { AppAbility } from '../casl/casl-ability.factory';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AdminSummaryService } from './admin-summary.service';
import { ExportReportDto } from './dto/export-report.dto';
import { SendRemindersDto } from './dto/send-reminders.dto';
import { UpdateOnboardingDto } from './dto/update-onboarding.dto';
import { RemindersService } from './reminders.service';
import { ReportsService } from './reports.service';

type AbilityRequest = { ability: AppAbility };

@Controller()
export class AdminController {
  constructor(
    private readonly summary: AdminSummaryService,
    private readonly reminders: RemindersService,
    private readonly reports: ReportsService,
  ) {}

  @Get('analytics/admin-summary')
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('view_org', 'Analytics')
  adminSummary(@CurrentUser() user: CurrentUserPayload) {
    return this.summary.summary(user.orgId);
  }

  @Get('company/onboarding')
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('view_org', 'Analytics')
  onboarding(@CurrentUser() user: CurrentUserPayload) {
    return this.summary.onboarding(user.orgId);
  }

  @Patch('company/onboarding')
  @HttpCode(204)
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('view_org', 'Analytics')
  skipOnboarding(@CurrentUser() user: CurrentUserPayload, @Body() _dto: UpdateOnboardingDto) {
    return this.summary.skipOnboarding(user.orgId);
  }

  @Post('reminders')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('create', 'Assignment')
  remind(@CurrentUser() user: CurrentUserPayload, @Body() dto: SendRemindersDto) {
    return this.reminders.send(user.orgId, dto);
  }

  @Post('reports/export')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('view_org', 'Analytics')
  exportReport(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Body() dto: ExportReportDto) {
    // Only admins hold role:create, which is what marks the audit-level export.
    return this.reports.export(user.orgId, user, req.ability.can('create', 'Role'), dto);
  }

  // Opened straight from a link (an <a href>), so no bearer token: the
  // unguessable, expiring token in the URL is the credential.
  @Get('reports/download/:token')
  async download(@Param('token') token: string, @Res() res: Response) {
    const file = await this.reports.fileFor(token);
    if (!file) throw new NotFoundException('Not Found');
    res.type(file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    file.stream.pipe(res);
  }
}
