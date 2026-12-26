import { CourseLockGuard } from './course-lock';
import { PublishedCourseAuditInterceptor } from '../audit/published-course-audit.interceptor';
import { Body, Controller, Delete, HttpCode, Param, Patch, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { CoursesService } from './courses.service';
import { CreateLessonDto } from './dto/create-lesson.dto';
import { UpdateLessonDto } from './dto/update-lesson.dto';
import { ReorderDto } from './dto/reorder.dto';

type AbilityRequest = { ability: AppAbility };

// Lessons, like modules, carry no org_id — scoping is enforced by resolving
// module -> course -> ability inside CoursesService. A lesson's actual
// content lives in LessonBlock (see lesson-blocks.controller.ts) — this
// controller only manages the lesson as a title/container.
@Controller('modules/:moduleId/lessons')
@UseGuards(JwtAuthGuard, AbilityGuard, CourseLockGuard)
@UseInterceptors(PublishedCourseAuditInterceptor)
export class LessonsController {
  constructor(private readonly courses: CoursesService) {}

  @Post()
  @CheckAbility('update', 'Course')
  create(@Req() req: AbilityRequest, @Param('moduleId') moduleId: string, @Body() dto: CreateLessonDto) {
    return this.courses.createLesson(req.ability, moduleId, dto);
  }

  // Declared before `:lessonId` for the same reason ModulesController's
  // `reorder` route is — a literal segment must be registered ahead of the
  // param route or it gets matched as a lessonId instead.
  @Patch('reorder')
  @CheckAbility('update', 'Course')
  reorder(@Req() req: AbilityRequest, @Param('moduleId') moduleId: string, @Body() dto: ReorderDto) {
    return this.courses.reorderLessons(req.ability, moduleId, dto);
  }

  @Patch(':lessonId')
  @CheckAbility('update', 'Course')
  update(
    @Req() req: AbilityRequest,
    @Param('moduleId') moduleId: string,
    @Param('lessonId') lessonId: string,
    @Body() dto: UpdateLessonDto,
  ) {
    return this.courses.updateLesson(req.ability, moduleId, lessonId, dto);
  }

  @Delete(':lessonId')
  @HttpCode(204)
  @CheckAbility('update', 'Course')
  remove(
    @Req() req: AbilityRequest,
    @Param('moduleId') moduleId: string,
    @Param('lessonId') lessonId: string,
  ) {
    return this.courses.removeLesson(req.ability, moduleId, lessonId);
  }
}
