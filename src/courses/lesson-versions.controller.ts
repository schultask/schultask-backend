import { CourseLockGuard } from './course-lock';
import { Controller, Get, HttpCode, Param, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { PublishedCourseAuditInterceptor } from '../audit/published-course-audit.interceptor';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { LessonVersionsService } from './lesson-versions.service';

type AbilityRequest = { ability: AppAbility };

// Earlier states of a lesson, saved before the AI rewrote it or a version was put back. Newest first.
@Controller('modules/:moduleId/lessons/:lessonId/versions')
@UseGuards(JwtAuthGuard, AbilityGuard, CourseLockGuard)
@UseInterceptors(PublishedCourseAuditInterceptor)
export class LessonVersionsController {
  constructor(private readonly versions: LessonVersionsService) {}

  @Get()
  @CheckAbility('update', 'Course')
  list(@Req() req: AbilityRequest, @Param('moduleId') moduleId: string, @Param('lessonId') lessonId: string) {
    return this.versions.list(req.ability, moduleId, lessonId);
  }

  @Post(':versionId/restore')
  @HttpCode(200)
  @CheckAbility('update', 'Course')
  restore(@Req() req: AbilityRequest, @Param('moduleId') moduleId: string, @Param('lessonId') lessonId: string, @Param('versionId') versionId: string) {
    return this.versions.restore(req.ability, moduleId, lessonId, versionId);
  }
}
