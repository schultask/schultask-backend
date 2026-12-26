import { CourseLockGuard } from './course-lock';
import { Controller, Get, HttpCode, Param, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { PublishedCourseAuditInterceptor } from '../audit/published-course-audit.interceptor';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { CourseSnapshotsService } from './course-snapshots.service';

type AbilityRequest = { ability: AppAbility };

// Earlier outlines of a draft course, saved before the AI wrote the whole course again. Newest first.
@Controller('courses/:courseId/snapshots')
@UseGuards(JwtAuthGuard, AbilityGuard, CourseLockGuard)
@UseInterceptors(PublishedCourseAuditInterceptor)
export class CourseSnapshotsController {
  constructor(private readonly snapshots: CourseSnapshotsService) {}

  @Get()
  @CheckAbility('update', 'Course')
  list(@Req() req: AbilityRequest, @Param('courseId') courseId: string) {
    return this.snapshots.list(req.ability, courseId);
  }

  @Post(':snapshotId/restore')
  @HttpCode(200)
  @CheckAbility('update', 'Course')
  restore(@Req() req: AbilityRequest, @Param('courseId') courseId: string, @Param('snapshotId') snapshotId: string) {
    return this.snapshots.restore(req.ability, courseId, snapshotId);
  }
}
