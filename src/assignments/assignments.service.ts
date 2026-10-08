import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { accessibleBy } from '@casl/prisma';
import { EnrollmentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CoursesService } from '../courses/courses.service';
import { StorageService } from '../storage/storage.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { CreateAssignmentDto } from './dto/create-assignment.dto';
import { UpdateProgressDto } from './dto/update-progress.dto';
import { SubmitQuizDto } from './dto/submit-quiz.dto';
import { AnswerQuestionDto } from './dto/answer-question.dto';
import {
  certificateInfo,
  courseCard,
  CourseTree,
  isQuizContent,
  learnerProgress,
  QuizQuestion,
  toIsoDate,
} from './learner-course';

// "multiple" questions score correct only if the submitted set is exactly
// the correct set — no partial credit, so a learner can't game a 4-option
// multi-select by just checking every box. "single" (including absent
// `type`, i.e. pre-existing quiz data) keeps the original strict-equality
// check unchanged.
function isQuestionCorrect(question: QuizQuestion, answer: string | string[] | undefined): boolean {
  if (question.type === 'multiple') {
    const correct = new Set(question.correctOptionIds ?? []);
    const given = new Set(Array.isArray(answer) ? answer : answer ? [answer] : []);
    return given.size === correct.size && [...given].every((id) => correct.has(id));
  }
  return typeof answer === 'string' && answer === question.correctOptionId;
}

function correctOptionIds(question: QuizQuestion): string[] {
  return question.type === 'multiple' ? (question.correctOptionIds ?? []) : question.correctOptionId ? [question.correctOptionId] : [];
}

@Injectable()
export class AssignmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
    private readonly storage: StorageService,
  ) {}

  // Two ids cross an org boundary here — the course and every target user —
  // and both have to be checked independently, or an admin could assign
  // their own course to another org's user, or another org's course to
  // their own users. See PROGRESS.md's Phase 5 notes.
  async create(ability: AppAbility, orgId: string, createdBy: string, dto: CreateAssignmentDto) {
    const course = await this.courses.findCourseOrThrow(ability, dto.courseId, 'update');
    if (course.status !== 'published') {
      throw new BadRequestException('Cannot assign a draft course');
    }

    const uniqueUserIds = [...new Set(dto.userIds)];
    const targetUsers = await this.prisma.user.findMany({
      where: { id: { in: uniqueUserIds }, orgId },
      select: { id: true },
    });
    if (targetUsers.length !== uniqueUserIds.length) {
      throw new BadRequestException('One or more target users are invalid for this organization');
    }

    return this.prisma.$transaction(async (tx) => {
      const assignment = await tx.assignment.create({
        data: {
          orgId,
          courseId: dto.courseId,
          createdBy,
          dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
          targets: { createMany: { data: uniqueUserIds.map((userId) => ({ userId })) } },
        },
        include: { targets: true },
      });

      // Assigning a course enrolls each target — creating the Enrollment
      // row here (rather than waiting for the learner to "start" it) is
      // what makes an assignment show up in a learner's course list at all.
      // skipDuplicates: a user can be assigned the same course more than
      // once (e.g. re-assigned after a deadline); Enrollment is unique on
      // (userId, courseId), so a second assignment must not reset progress.
      await tx.enrollment.createMany({
        data: uniqueUserIds.map((userId) => ({ userId, courseId: dto.courseId })),
        skipDuplicates: true,
      });

      return assignment;
    });
  }

  async findAll(ability: AppAbility) {
    return this.prisma.assignment.findMany({
      where: accessibleBy(ability, 'read').Assignment,
      include: { targets: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(ability: AppAbility, id: string) {
    const assignment = await this.prisma.assignment.findFirst({
      where: { AND: [{ id }, accessibleBy(ability, 'read').Assignment] },
      include: { targets: true, course: true },
    });
    if (!assignment) throw new NotFoundException('Assignment not found');
    return assignment;
  }

  // Self-scoped — a learner sees only what they're targeted by, by ownership,
  // not through an org-wide CASL permission (learners have no `assignment`
  // permission at all, see seed.ts).
  async findMine(userId: string) {
    return this.prisma.assignmentTarget.findMany({
      where: { userId },
      include: { assignment: { include: { course: true } } },
    });
  }

  private readonly courseInclude = {
    modules: {
      orderBy: { sortOrder: 'asc' },
      include: {
        lessons: {
          orderBy: { sortOrder: 'asc' },
          include: { blocks: { orderBy: { sortOrder: 'asc' } } },
        },
      },
    },
  } satisfies Prisma.CourseInclude;

  // Lessons the learner finished (from the lesson_completed events the player
  // emits) and how many times they submitted each quiz block, for the given
  // courses. One query each, whatever the number of courses.
  private async learnerActivity(userId: string, courses: CourseTree[]) {
    const lessonIds = courses.flatMap((c) => c.modules.flatMap((m) => m.lessons.map((l) => l.id)));
    const blockIds = courses.flatMap((c) =>
      c.modules.flatMap((m) => m.lessons.flatMap((l) => l.blocks.filter((b) => b.type === 'quiz').map((b) => b.id))),
    );
    const [completedRows, attemptRows] = await Promise.all([
      this.prisma.learningEvent.findMany({
        where: { userId, verb: 'lesson_completed', objectType: 'lesson', objectId: { in: lessonIds } },
        distinct: ['objectId'],
        select: { objectId: true },
      }),
      this.prisma.learningEvent.groupBy({
        by: ['objectId'],
        where: { userId, verb: 'quiz_submitted', objectId: { in: blockIds } },
        _count: { _all: true },
      }),
    ]);
    return {
      completed: new Set(completedRows.map((r) => r.objectId)),
      attempts: new Map(attemptRows.map((r) => [r.objectId, r._count._all])),
    };
  }

  // Due date and assigner come from the assignments that target this learner
  // (earliest due date wins; the newest assignment names the assigner). A
  // course with no assignment was chosen by the learner: required = false.
  private async assignmentInfo(userId: string, courseIds: string[]) {
    const targets = await this.prisma.assignmentTarget.findMany({
      where: { userId, assignment: { courseId: { in: courseIds } } },
      include: { assignment: { include: { creator: { select: { id: true, name: true } } } } },
    });
    const byCourse = new Map<string, { dueDate: Date | null; assignedBy: { id: string; name: string }; newest: Date }>();
    for (const { assignment } of targets) {
      const known = byCourse.get(assignment.courseId);
      const dueDate =
        known?.dueDate && assignment.dueDate
          ? (known.dueDate < assignment.dueDate ? known.dueDate : assignment.dueDate)
          : (known?.dueDate ?? assignment.dueDate);
      const newer = !known || assignment.createdAt > known.newest;
      byCourse.set(assignment.courseId, {
        dueDate,
        assignedBy: newer ? assignment.creator : known.assignedBy,
        newest: newer ? assignment.createdAt : known.newest,
      });
    }
    return byCourse;
  }

  async findMyEnrollments(userId: string) {
    const enrollments = await this.prisma.enrollment.findMany({
      where: { userId },
      include: { course: { include: this.courseInclude } },
      orderBy: { startedAt: 'desc' },
    });
    const courses = enrollments.map((e) => e.course);
    const [activity, assigned] = await Promise.all([
      this.learnerActivity(userId, courses),
      this.assignmentInfo(userId, courses.map((c) => c.id)),
    ]);

    return enrollments.map(({ course, ...enrollment }) => {
      const progress = learnerProgress(course, activity.completed, enrollment.status !== 'not_started', activity.attempts);
      const assignment = assigned.get(course.id);
      const { modules: _modules, ...courseRow } = course;
      return {
        ...enrollment,
        course: { ...courseRow, ...courseCard(course) },
        dueDate: toIsoDate(assignment?.dueDate ?? null),
        assignedBy: assignment?.assignedBy ?? null,
        completedLessonCount: progress.completedLessonCount,
        nextLesson: progress.nextLesson,
        modules: progress.modules,
        certificateId: null,
        required: !!assignment,
        certificateValidUntil: null,
      };
    });
  }

  // The course player's fetch — deliberately NOT `CoursesService.findOne`
  // (gated on `read`/`Course`), because a learner has org-wide `course:read`
  // and a bare course id would let them open a draft they were never
  // enrolled in (the gap flagged in Phase 4/5's notes). Requiring the id to
  // resolve through the learner's own enrollment closes it on the one path
  // that's actually reachable from the player UI.
  async findEnrollmentCourse(userId: string, enrollmentId: string) {
    const enrollment = await this.prisma.enrollment.findFirst({
      where: { id: enrollmentId, userId },
      include: { course: { include: this.courseInclude } },
    });
    if (!enrollment) throw new NotFoundException('Enrollment not found');
    const course = enrollment.course;

    const [activity, assigned, author] = await Promise.all([
      this.learnerActivity(userId, [course]),
      this.assignmentInfo(userId, [course.id]),
      this.prisma.user.findUniqueOrThrow({ where: { id: course.createdBy }, select: { id: true, name: true } }),
    ]);
    const progress = learnerProgress(course, activity.completed, enrollment.status !== 'not_started', activity.attempts);
    const assignment = assigned.get(course.id);

    // The answer key (correctOptionId) must never reach the learner's browser
    // before they submit — this is the one path a plain <img src>-style network
    // inspection could otherwise read it from. Every quiz *block* (a lesson can
    // hold more than one) gets its correct answers stripped, not just quiz
    // lessons as a whole. The explanation and topic are also withheld until the
    // learner answers (quiz-answer / quiz-submit return them). GET /courses/:id
    // (admin) is untouched; admins need to see and edit correct answers.
    return {
      ...enrollment,
      course: {
        ...course,
        modules: course.modules.map((module) => ({
          ...module,
          lessons: module.lessons.map((lesson) => ({
            ...lesson,
            blocks: lesson.blocks.map((block) => {
              if (block.type !== 'quiz' || !isQuizContent(block.contentJson)) return block;
              return {
                ...block,
                contentJson: {
                  passingScorePct: block.contentJson.passingScorePct,
                  questions: block.contentJson.questions.map((q) => ({
                    id: q.id,
                    prompt: q.prompt,
                    options: q.options,
                    type: q.type,
                  })),
                },
              };
            }),
          })),
        })),
      },
      dueDate: toIsoDate(assignment?.dueDate ?? null),
      assignedBy: assignment?.assignedBy ?? null,
      author,
      category: course.category,
      difficulty: course.difficulty,
      languages: course.languages,
      topicTags: course.topicTags,
      learningOutcomes: course.learningOutcomes,
      lessonMeta: progress.lessonMeta,
      currentLessonId: progress.currentLessonId,
      certificate: certificateInfo(course, enrollment.status === 'completed'),
    };
  }

  // The player's media source for an uploaded image/video block —
  // deliberately not CoursesService.getBlockContentStream (gated on
  // course:read), for the same reason findEnrollmentCourse above isn't
  // CoursesService.findOne: a learner has org-wide course:read, so a
  // module-scoped route would let them stream a draft course's content
  // they were never assigned. Resolving through the enrollment closes that
  // on the one path the player actually calls.
  async getBlockContentForEnrollment(userId: string, enrollmentId: string, lessonId: string, blockId: string) {
    const enrollment = await this.prisma.enrollment.findFirst({ where: { id: enrollmentId, userId } });
    if (!enrollment) throw new NotFoundException('Enrollment not found');

    const block = await this.prisma.lessonBlock.findFirst({
      where: { id: blockId, lessonId, lesson: { module: { courseId: enrollment.courseId } } },
    });
    if (!block) throw new NotFoundException('Block not found');
    if (!block.contentKey) throw new NotFoundException('Block has no uploaded content');

    const [stream, contentType] = await Promise.all([
      this.storage.getObjectStream(block.contentKey),
      this.storage.getContentType(block.contentKey),
    ]);
    return { stream, contentType };
  }

  // Shared by quiz-answer and quiz-submit: the learner's own enrollment, the
  // block inside that enrollment's course, and its parsed quiz content.
  private async findQuizBlock(userId: string, enrollmentId: string, lessonId: string, blockId: string) {
    const enrollment = await this.prisma.enrollment.findFirst({ where: { id: enrollmentId, userId } });
    if (!enrollment) throw new NotFoundException('Enrollment not found');

    const block = await this.prisma.lessonBlock.findFirst({
      where: { id: blockId, lessonId, lesson: { module: { courseId: enrollment.courseId } } },
    });
    if (!block) throw new NotFoundException('Block not found');
    if (block.type !== 'quiz') throw new BadRequestException('This block is not a quiz');
    if (!isQuizContent(block.contentJson) || block.contentJson.questions.length === 0) {
      throw new BadRequestException('This quiz has no questions');
    }
    return { block, content: block.contentJson };
  }

  // Per-question feedback right after the learner answers inside a knowledge
  // check. Reveals that one question's answer by design.
  async answerQuestion(userId: string, enrollmentId: string, lessonId: string, blockId: string, dto: AnswerQuestionDto) {
    const { content } = await this.findQuizBlock(userId, enrollmentId, lessonId, blockId);
    const question = content.questions.find((q) => q.id === dto.questionId);
    if (!question) throw new NotFoundException('Question not found');
    return {
      questionId: question.id,
      correct: isQuestionCorrect(question, dto.answer),
      correctOptionIds: correctOptionIds(question),
      explanation: question.explanation ?? '',
    };
  }

  async submitQuiz(
    userId: string,
    orgId: string,
    enrollmentId: string,
    lessonId: string,
    blockId: string,
    dto: SubmitQuizDto,
  ) {
    const { content } = await this.findQuizBlock(userId, enrollmentId, lessonId, blockId);

    const questions = content.questions;
    const correctCount = questions.filter((q) => isQuestionCorrect(q, dto.answers[q.id])).length;
    const totalCount = questions.length;
    const scorePct = Math.round((correctCount / totalCount) * 100);
    // No threshold set (the common case for existing quizzes) means "any
    // score passes" — matches the pre-existing behavior exactly rather than
    // silently failing every quiz written before passingScorePct existed.
    const passMarkPct = content.passingScorePct ?? 0;
    const passed = scorePct >= passMarkPct;
    const attemptNumber =
      (await this.prisma.learningEvent.count({
        where: { userId, verb: 'quiz_submitted', objectId: blockId },
      })) + 1;

    await this.prisma.learningEvent.create({
      data: {
        orgId,
        userId,
        verb: 'quiz_submitted',
        objectType: 'lesson_block',
        objectId: blockId,
        result: { scorePct, correctCount, totalCount, passed, attemptNumber },
      },
    });

    const optionText = (q: QuizQuestion, ids: string[]) =>
      ids.map((id) => q.options.find((o) => o.id === id)?.text).filter((t): t is string => !!t);
    const topics = new Map<string, { correctCount: number; totalCount: number }>();
    const toReview: { questionId: string; prompt: string; yourAnswerText: string[]; correctAnswerText: string[]; explanation: string }[] = [];
    for (const q of questions) {
      const correct = isQuestionCorrect(q, dto.answers[q.id]);
      const topic = topics.get(q.topic ?? 'General') ?? { correctCount: 0, totalCount: 0 };
      topic.totalCount++;
      if (correct) topic.correctCount++;
      topics.set(q.topic ?? 'General', topic);
      if (!correct) {
        const given = dto.answers[q.id];
        toReview.push({
          questionId: q.id,
          prompt: q.prompt,
          yourAnswerText: optionText(q, Array.isArray(given) ? given : given ? [given] : []),
          correctAnswerText: optionText(q, correctOptionIds(q)),
          explanation: q.explanation ?? '',
        });
      }
    }

    return {
      scorePct,
      correctCount,
      totalCount,
      passed,
      passMarkPct,
      attemptNumber,
      byTopic: [...topics].map(([topic, counts]) => ({ topic, ...counts })),
      toReview,
    };
  }

  private async findNoteLesson(userId: string, enrollmentId: string, lessonId: string) {
    const enrollment = await this.prisma.enrollment.findFirst({ where: { id: enrollmentId, userId } });
    if (!enrollment) throw new NotFoundException('Enrollment not found');
    const lesson = await this.prisma.lesson.findFirst({
      where: { id: lessonId, module: { courseId: enrollment.courseId } },
      select: { id: true },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');
  }

  async getNote(userId: string, enrollmentId: string, lessonId: string) {
    await this.findNoteLesson(userId, enrollmentId, lessonId);
    const note = await this.prisma.lessonNote.findUnique({ where: { userId_lessonId: { userId, lessonId } } });
    return { body: note?.body ?? '', updatedAt: note?.updatedAt.toISOString() ?? null };
  }

  async putNote(userId: string, enrollmentId: string, lessonId: string, body: string) {
    await this.findNoteLesson(userId, enrollmentId, lessonId);
    const note = await this.prisma.lessonNote.upsert({
      where: { userId_lessonId: { userId, lessonId } },
      create: { userId, lessonId, body },
      update: { body },
    });
    return { body: note.body, updatedAt: note.updatedAt.toISOString() };
  }

  async updateMyProgress(userId: string, enrollmentId: string, dto: UpdateProgressDto) {
    const enrollment = await this.prisma.enrollment.findFirst({
      where: { id: enrollmentId, userId },
    });
    if (!enrollment) throw new NotFoundException('Enrollment not found');

    const now = new Date();
    const status =
      dto.progressPct >= 100
        ? EnrollmentStatus.completed
        : dto.progressPct > 0
          ? EnrollmentStatus.in_progress
          : EnrollmentStatus.not_started;

    return this.prisma.enrollment.update({
      where: { id: enrollmentId },
      data: {
        progressPct: dto.progressPct,
        status,
        startedAt: enrollment.startedAt ?? (status !== EnrollmentStatus.not_started ? now : undefined),
        completedAt: status === EnrollmentStatus.completed ? (enrollment.completedAt ?? now) : null,
      },
    });
  }

  // Manager/admin view of who's enrolled in a course — scoped by resolving
  // the course through CASL first (Enrollment itself carries no org_id).
  async findEnrollmentsForCourse(ability: AppAbility, courseId: string) {
    await this.courses.findCourseOrThrow(ability, courseId, 'read');
    return this.prisma.enrollment.findMany({
      where: { courseId },
      include: { user: { select: { id: true, name: true, email: true } } },
    });
  }
}
