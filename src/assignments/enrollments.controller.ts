import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { AssignmentsService } from './assignments.service';
import { NamedResultsService } from '../company/named-results.service';
import { apiError } from '../common/api-error';
import { SubmitQuizDto } from './dto/submit-quiz.dto';
import { AnswerQuestionDto } from './dto/answer-question.dto';
import { PutNoteDto } from './dto/put-note.dto';
import { GrantQuizAttemptsDto } from './dto/grant-quiz-attempts.dto';

type AbilityRequest = { ability: AppAbility };

@Controller()
@UseGuards(JwtAuthGuard, AbilityGuard)
export class EnrollmentsController {
  constructor(
    private readonly assignments: AssignmentsService,
    private readonly named: NamedResultsService,
  ) {}

  // Self-scoped by ownership, same as /assignments/me — no CASL check,
  // since Enrollment carries no org_id to condition on and a learner's own
  // enrollments are always theirs to read.
  @Get('enrollments/me')
  findMine(@CurrentUser() user: CurrentUserPayload) {
    return this.assignments.findMyEnrollments(user.id);
  }

  // The learner asks for a lesson to be marked complete; the server decides
  // (see AssignmentsService.completeLesson). There is no route that takes a
  // progress percentage from the client.
  @Post('enrollments/:id/lessons/:lessonId/complete')
  @HttpCode(200)
  completeLesson(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Param('lessonId') lessonId: string) {
    return this.assignments.completeLesson(user.id, user.orgId, id, lessonId);
  }

  // The player calls this when a lesson opens. It records the first open, which starts the clock for a
  // lesson's minimum time (see completeLesson).
  @Post('enrollments/:id/lessons/:lessonId/open')
  @HttpCode(204)
  async openLesson(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Param('lessonId') lessonId: string) {
    await this.assignments.openLesson(user.id, id, lessonId);
  }

  @Post('enrollments/:id/lessons/:lessonId/blocks/:blockId/acknowledge')
  @HttpCode(204)
  async acknowledge(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Param('lessonId') lessonId: string, @Param('blockId') blockId: string) {
    await this.assignments.acknowledgeBlock(user.id, id, lessonId, blockId);
  }

  // The course player's data source — course + modules + lessons, reached
  // only through the requester's own enrollment. See
  // AssignmentsService.findEnrollmentCourse for why this isn't just
  // GET /courses/:id.
  @Get('enrollments/:id/course')
  getCourse(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.assignments.findEnrollmentCourse(user.id, id);
  }

  // Media for an image/video block — see
  // AssignmentsService.getBlockContentForEnrollment for why this is a
  // separate route from the admin builder's module-scoped one.
  @Get('enrollments/:id/lessons/:lessonId/blocks/:blockId/content')
  async getBlockContent(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Param('blockId') blockId: string,
    @Res() res: Response,
  ) {
    const { stream, contentType } = await this.assignments.getBlockContentForEnrollment(user.id, id, lessonId, blockId);
    res.type(contentType);
    stream.pipe(res);
  }

  // Scoring stays server-side (see AssignmentsService.submitQuiz) so the answer
  // key is never present in a response the learner's browser can inspect. A
  // lesson can hold more than one quiz block, so submission is scoped to
  // the specific block, not just the lesson.
  @Post('enrollments/:id/lessons/:lessonId/blocks/:blockId/quiz-submit')
  @HttpCode(200)
  submitQuiz(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Param('blockId') blockId: string,
    @Body() dto: SubmitQuizDto,
  ) {
    return this.assignments.submitQuiz(user.id, user.orgId, id, lessonId, blockId, dto);
  }

  @Post('enrollments/:id/lessons/:lessonId/blocks/:blockId/quiz-answer')
  @HttpCode(200)
  answerQuestion(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Param('blockId') blockId: string,
    @Body() dto: AnswerQuestionDto,
  ) {
    return this.assignments.answerQuestion(user.id, id, lessonId, blockId, dto);
  }

  // Immediate feedback inside a practice block. Nothing is graded or stored.
  @Post('enrollments/:id/lessons/:lessonId/blocks/:blockId/practice-answer')
  @HttpCode(200)
  practiceAnswer(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Param('blockId') blockId: string,
    @Body() dto: AnswerQuestionDto,
  ) {
    return this.assignments.practiceAnswer(user.id, id, lessonId, blockId, dto);
  }

  @Get('enrollments/:id/lessons/:lessonId/note')
  getNote(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Param('lessonId') lessonId: string) {
    return this.assignments.getNote(user.id, id, lessonId);
  }

  @Put('enrollments/:id/lessons/:lessonId/note')
  putNote(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
    @Param('lessonId') lessonId: string,
    @Body() dto: PutNoteDto,
  ) {
    return this.assignments.putNote(user.id, id, lessonId, dto.body);
  }

  // Manager/admin view of a course's enrollments — scoped by resolving the
  // course through CASL (see AssignmentsService.findEnrollmentsForCourse).
  @Get('courses/:courseId/enrollments')
  @CheckAbility('update', 'Course')
  async findForCourse(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('courseId') courseId: string) {
    if (!(await this.named.canSee(user.id, user.orgId))) {
      throw apiError(HttpStatus.FORBIDDEN, 'named_results_restricted', 'Named results are for admins.');
    }
    return this.assignments.findEnrollmentsForCourse(req.ability, courseId);
  }

  // Give one learner more attempts on a limited quiz. Same gate as the
  // enrollment list above: it names a person's quiz result, so a manager needs
  // named results switched on. Every grant is written to the audit log.
  @Post('courses/:courseId/enrollments/:enrollmentId/quiz-attempt-grants')
  @CheckAbility('create', 'Assignment')
  async grantQuizAttempts(
    @Req() req: AbilityRequest,
    @CurrentUser() user: CurrentUserPayload,
    @Param('courseId') courseId: string,
    @Param('enrollmentId') enrollmentId: string,
    @Body() dto: GrantQuizAttemptsDto,
  ) {
    if (!(await this.named.canSee(user.id, user.orgId))) {
      throw apiError(HttpStatus.FORBIDDEN, 'named_results_restricted', 'Named results are for admins.');
    }
    return this.assignments.grantQuizAttempts(req.ability, user.orgId, user.id, courseId, enrollmentId, dto);
  }
}
