import { CourseLockGuard } from './course-lock';
import { PublishedCourseAuditInterceptor } from '../audit/published-course-audit.interceptor';
import { Body, Controller, Delete, HttpCode, Param, Patch, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { CoursesService } from './courses.service';
import { CreateModuleDto } from './dto/create-module.dto';
import { UpdateModuleDto } from './dto/update-module.dto';
import { ReorderDto } from './dto/reorder.dto';

type AbilityRequest = { ability: AppAbility };

// Modules have no org_id of their own — every route here resolves the
// parent course through CoursesService, which is what actually enforces
// org scoping (see the comment on Module in schema.prisma).
@Controller('courses/:courseId/modules')
@UseGuards(JwtAuthGuard, AbilityGuard, CourseLockGuard)
@UseInterceptors(PublishedCourseAuditInterceptor)
export class ModulesController {
  constructor(private readonly courses: CoursesService) {}

  @Post()
  @CheckAbility('update', 'Course')
  create(@Req() req: AbilityRequest, @Param('courseId') courseId: string, @Body() dto: CreateModuleDto) {
    return this.courses.createModule(req.ability, courseId, dto);
  }

  // Registered ahead of the `:moduleId` route below — Nest/Express match
  // path segments in declaration order, so a literal "reorder" segment here
  // has to come first or it would be swallowed as a moduleId value by the
  // param route instead.
  @Patch('reorder')
  @CheckAbility('update', 'Course')
  reorder(@Req() req: AbilityRequest, @Param('courseId') courseId: string, @Body() dto: ReorderDto) {
    return this.courses.reorderModules(req.ability, courseId, dto);
  }

  @Patch(':moduleId')
  @CheckAbility('update', 'Course')
  update(
    @Req() req: AbilityRequest,
    @Param('courseId') courseId: string,
    @Param('moduleId') moduleId: string,
    @Body() dto: UpdateModuleDto,
  ) {
    return this.courses.updateModule(req.ability, courseId, moduleId, dto);
  }

  @Delete(':moduleId')
  @HttpCode(204)
  @CheckAbility('update', 'Course')
  remove(
    @Req() req: AbilityRequest,
    @Param('courseId') courseId: string,
    @Param('moduleId') moduleId: string,
  ) {
    return this.courses.removeModule(req.ability, courseId, moduleId);
  }
}
