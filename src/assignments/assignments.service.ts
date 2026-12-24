import { isUnfilledPlaceholder } from '../courses/block-content';
import { BadRequestException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { accessibleBy } from '@casl/prisma';
import { EnrollmentStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CoursesService } from '../courses/courses.service';
import { StorageService } from '../storage/storage.service';
import { CertificatesService } from '../certificates/certificates.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { CreateAssignmentDto } from './dto/create-assignment.dto';
import { SubmitQuizDto } from './dto/submit-quiz.dto';
import { courseTreeInclude, cycleStarts, loadLearnerActivity } from './learner-activity';
import { AnswerQuestionDto } from './dto/answer-question.dto';
import { answerFeedback, correctAnswerText, givenAnswerText, isGraded, isQuestionCorrect, learnerQuestion, personalityOutcome, recordedAnswer } from './grading';
import { apiError } from '../common/api-error';
import { isFromEarlierRun, startNewRun } from './runs';
import { MIN_GROUP_ANONYMOUS } from '../company/named-results.service';
import { AuditService } from '../audit/audit.service';
import { GrantQuizAttemptsDto } from './dto/grant-quiz-attempts.dto';
import {
  certificateInfo,
  completionBlocker,
  acknowledgementText,
  courseCard,
  enrollmentProgress,
  isQuizContent,
  learnerProgress,
  lessonMinSeconds,
  practiceFeedback,
  minimumTimeLeft,
  QuizContent,
  quizAccess,
  quizAttemptLimit,
  toIsoDate,
} from './learner-course';

// The story in front of a practice block is content, not an answer key, so learners get it.
function practiceStory(json: unknown): { scenario?: string } {
  const scenario = (json as { scenario?: unknown } | null)?.scenario;
  return typeof scenario === 'string' ? { scenario } : {};
}

@Injectable()
export class AssignmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
    private readonly storage: StorageService,
    private readonly certificates: CertificatesService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  // Three kinds of id cross an org boundary here — the course, every target
  // user and every target team — and each has to be checked independently,
  // or an admin could assign their own course to another org's user, or
  // another org's course to their own users. See PROGRESS.md's Phase 5 notes.
  async create(ability: AppAbility, orgId: string, createdBy: string, dto: CreateAssignmentDto) {
    const course = await this.courses.findCourseOrThrow(ability, dto.courseId, 'update');
    if (course.status !== 'published') {
      throw new BadRequestException('Cannot assign a draft course');
    }

    const personIds = [...new Set(dto.userIds ?? [])];
    const teamIds = [...new Set(dto.teamIds ?? [])];
    if (personIds.length + teamIds.length === 0) {
      throw new BadRequestException('Pick at least one person or team');
    }

    const [people, teamRows] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: personIds }, orgId, deletedAt: null, deactivatedAt: null }, select: { id: true, name: true } }),
      this.prisma.team.findMany({ where: { id: { in: teamIds }, orgId }, include: { memberships: { where: { user: { deletedAt: null, deactivatedAt: null } }, select: { userId: true } } } }),
    ]);
    if (people.length !== personIds.length) {
      throw new BadRequestException('One or more target users are invalid for this organization');
    }
    const teams = teamRows.map((t) => ({ name: t.name, members: t.memberships.map((m) => ({ id: m.userId })) }));
    if (teams.length !== teamIds.length) {
      throw new BadRequestException('One or more target teams are invalid for this organization');
    }

    const targetIds = [...new Set([...personIds, ...teams.flatMap((t) => t.members.map((m) => m.id))])];
    if (targetIds.length === 0) throw new BadRequestException('The chosen teams have no members');
    const { kind, label } = await this.describeTarget(orgId, targetIds, people, teams);

    const assignment = await this.prisma.$transaction(async (tx) => {
      const created = await tx.assignment.create({
        data: {
          orgId,
          courseId: dto.courseId,
          createdBy,
          dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
          targetKind: kind,
          targetLabel: label,
          remindDaysBefore: dto.dueDate ? (dto.remindDaysBefore ?? null) : null,
          targets: { createMany: { data: targetIds.map((userId) => ({ userId })) } },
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
        data: targetIds.map((userId) => ({ userId, courseId: dto.courseId })),
        skipDuplicates: true,
      });

      // Someone whose certificate runs out before the new due date has to do the training again.
      const expiring = await tx.enrollment.findMany({
        where: {
          courseId: dto.courseId,
          userId: { in: targetIds },
          status: 'completed',
          certificate: { validUntil: { lt: new Date(dto.dueDate ?? new Date().toISOString().slice(0, 10)) } },
        },
      });
      for (const enrollment of expiring) await startNewRun(tx, enrollment, new Date());

      return created;
    });

    const enrollments = await this.prisma.enrollment.findMany({
      where: { courseId: dto.courseId, userId: { in: targetIds } },
      select: { id: true, userId: true },
    });
    await this.notifications.notifyAssigned(orgId, course, assignment.dueDate, enrollments);
    return assignment;
  }

  // "Everyone" when the targets are the whole active org; one team by name;
  // otherwise team names plus the individually picked people.
  private async describeTarget(
    orgId: string,
    targetIds: string[],
    people: { id: string; name: string }[],
    teams: { name: string; members: { id: string }[] }[],
  ) {
    const orgSize = await this.prisma.user.count({ where: { orgId, deletedAt: null, deactivatedAt: null } });
    if (targetIds.length === orgSize) return { kind: 'everyone' as const, label: 'Everyone' };
    if (teams.length === 1 && people.length === 0) return { kind: 'team' as const, label: teams[0].name };

    const covered = new Set(teams.flatMap((t) => t.members.map((m) => m.id)));
    const extra = people.filter((p) => !covered.has(p.id));
    const parts = teams.map((t) => t.name);
    if (extra.length > 0) {
      parts.push(extra.length <= 2 && teams.length === 0 ? extra.map((p) => p.name).join(', ') : `${extra.length} ${extra.length === 1 ? 'person' : 'people'}`);
    }
    return { kind: 'people' as const, label: parts.join(', ') };
  }

  // The assignments list: one row per assignment with its completion rolled
  // up from the targets' enrollments. Totals only, no per-person detail.
  async findAll(ability: AppAbility, namedResults: boolean, page = 1) {
    const pageSize = 20;
    const where = accessibleBy(ability, 'read').Assignment;
    const [total, rows] = await Promise.all([
      this.prisma.assignment.count({ where }),
      this.prisma.assignment.findMany({
        where,
        include: { course: { select: { title: true } }, targets: { select: { userId: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    const enrollments = rows.length
      ? await this.prisma.enrollment.findMany({
          where: { OR: rows.map((r) => ({ courseId: r.courseId, userId: { in: r.targets.map((t) => t.userId) } })) },
          select: { userId: true, courseId: true, status: true, cycleStartedAt: true },
        })
      : [];
    const byPair = new Map(enrollments.map((e) => [`${e.userId}:${e.courseId}`, e]));
    const today = new Date(new Date().toISOString().slice(0, 10));

    return {
      items: rows.map((r) => {
        const members = r.targets.length;
        const completed = r.targets.filter((t) => {
          const enrollment = byPair.get(`${t.userId}:${r.courseId}`);
          return enrollment?.status === 'completed' || isFromEarlierRun(r.dueDate, enrollment);
        }).length;
        // The totals of a few people are those people's results (FA3.2.5).
        const shown = namedResults || members >= MIN_GROUP_ANONYMOUS;
        const overdueCount = r.dueDate && r.dueDate < today ? members - completed : 0;
        return {
          id: r.id,
          courseId: r.courseId,
          courseTitle: r.course.title,
          target: { kind: r.targetKind, label: r.targetLabel || `${members} ${members === 1 ? 'person' : 'people'}`, memberCount: members },
          dueDate: r.dueDate ? r.dueDate.toISOString().slice(0, 10) : null,
          ...(shown && {
            completionPct: members ? Math.round((completed / members) * 100) : 0,
            overdueCount,
            status:
              overdueCount > 0 ? ('overdue' as const) : completed === members ? ('completed' as const) : !r.dueDate ? ('no_due_date' as const) : ('on_track' as const),
          }),
          createdAt: r.createdAt.toISOString(),
        };
      }),
      total,
      page,
      pageSize,
    };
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

  // Due date and assigner come from the assignments that target this learner
  // (earliest due date wins; the newest assignment names the assigner). A
  // course with no assignment was chosen by the learner: required = false.
  private async assignmentInfo(userId: string, courseIds: string[]) {
    const targets = await this.prisma.assignmentTarget.findMany({
      where: { userId, assignment: { courseId: { in: courseIds } } },
      include: { assignment: { include: { creator: { select: { id: true, name: true } } } } },
    });
    const byCourse = new Map<string, { dueDate: Date | null; assignedBy: { id: string; name: string }; newest: Date }>();
    // A due date from before the learner's current run belongs to an earlier run (see Enrollment.cycleStartedAt).
    const starts = await cycleStarts(this.prisma, userId, courseIds);
    for (const { assignment: original } of targets) {
      const runStart = starts.get(original.courseId);
      const assignment = original.dueDate && runStart && original.dueDate < runStart ? { ...original, dueDate: null } : original;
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
      include: { course: { include: courseTreeInclude } },
      orderBy: { startedAt: 'desc' },
    });
    const courses = enrollments.map((e) => e.course);
    const [activity, assigned, certs] = await Promise.all([
      loadLearnerActivity(this.prisma, userId, courses),
      this.assignmentInfo(userId, courses.map((c) => c.id)),
      this.certificates.certificateIdsFor(enrollments.map((e) => e.id)),
    ]);

    return enrollments.map(({ course, ...enrollment }) => {
      const progress = learnerProgress(course, activity.completed, enrollment.status !== 'not_started', activity.attempts, activity.granted);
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
        certificateId: certs.get(enrollment.id)?.id ?? null,
        required: !!assignment,
        certificateValidUntil: toIsoDate(certs.get(enrollment.id)?.validUntil ?? null),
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
      include: { course: { include: courseTreeInclude } },
    });
    if (!enrollment) throw new NotFoundException('Enrollment not found');
    const course = enrollment.course;

    const [activity, assigned, author] = await Promise.all([
      loadLearnerActivity(this.prisma, userId, [course]),
      this.assignmentInfo(userId, [course.id]),
      this.prisma.user.findUniqueOrThrow({ where: { id: course.createdBy }, select: { id: true, name: true } }),
    ]);
    const progress = learnerProgress(course, activity.completed, enrollment.status !== 'not_started', activity.attempts, activity.granted);
    const assignment = assigned.get(course.id);
    const confirmed = await this.prisma.blockCompletion.findMany({ where: { enrollmentId, block: { type: 'acknowledgement' } }, select: { blockId: true } });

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
            blocks: lesson.blocks.filter((block) => !isUnfilledPlaceholder(block)).map((block) => {
              if ((block.type !== 'quiz' && block.type !== 'practice') || !isQuizContent(block.contentJson)) return block;
              return {
                ...block,
                contentJson: {
                  passingScorePct: block.contentJson.passingScorePct,
                  ...(block.type === 'practice' ? practiceStory(block.contentJson) : {}),
                  questions: block.contentJson.questions.map(learnerQuestion),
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
      acknowledgedBlockIds: confirmed.map((c) => c.blockId),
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

  // The attempt limit this learner has on a quiz: the author's limit plus any
  // manager grant. `db` is a transaction when the caller holds the enrollment lock.
  private async attemptLimit(db: Pick<PrismaService, 'quizAttemptGrant'>, enrollmentId: string, blockId: string, content: QuizContent, since: Date) {
    const granted = await db.quizAttemptGrant.aggregate({ where: { enrollmentId, blockId, createdAt: { gte: since } }, _sum: { extraAttempts: true } });
    return quizAttemptLimit(content, granted._sum.extraAttempts ?? 0);
  }

  // Attempts count from the start of the learner's current run of the course (Enrollment.cycleStartedAt).
  private async attemptsMade(db: Pick<PrismaService, 'learningEvent'>, userId: string, blockId: string, since: Date) {
    return db.learningEvent.count({ where: { userId, verb: 'quiz_submitted', objectId: blockId, createdAt: { gte: since } } });
  }

  // Per-question feedback right after the learner answers inside a knowledge
  // check. Reveals that one question's answer by design.
  async answerQuestion(userId: string, enrollmentId: string, lessonId: string, blockId: string, dto: AnswerQuestionDto) {
    const { content } = await this.findQuizBlock(userId, enrollmentId, lessonId, blockId);
    const question = content.questions.find((q) => q.id === dto.questionId);
    if (!question) throw new NotFoundException('Question not found');

    const { cycleStartedAt: since } = await this.prisma.enrollment.findUniqueOrThrow({ where: { id: enrollmentId }, select: { cycleStartedAt: true } });
    const [attemptsMade, passed] = await Promise.all([
      this.attemptsMade(this.prisma, userId, blockId, since),
      this.prisma.blockCompletion.count({ where: { enrollmentId, blockId } }),
    ]);
    if (!quizAccess(attemptsMade, passed > 0, await this.attemptLimit(this.prisma, enrollmentId, blockId, content, since), content.passingScorePct ?? 0).canSeeAnswers) {
      throw apiError(HttpStatus.CONFLICT, 'quiz_not_finished', 'The answers show after you pass the quiz or use all your attempts.');
    }
    return answerFeedback(question, dto.answer);
  }

  // Feedback inside a practice block. Nothing is stored and nothing is limited, so the learner can try again.
  async practiceAnswer(userId: string, enrollmentId: string, lessonId: string, blockId: string, dto: AnswerQuestionDto) {
    const enrollment = await this.prisma.enrollment.findFirst({ where: { id: enrollmentId, userId }, select: { courseId: true } });
    if (!enrollment) throw new NotFoundException('Enrollment not found');
    const block = await this.prisma.lessonBlock.findFirst({ where: { id: blockId, lessonId, type: 'practice', lesson: { module: { courseId: enrollment.courseId } } } });
    if (!block) throw new NotFoundException('Block not found');
    return practiceFeedback(block.contentJson, dto);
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

    const questions = content.questions.filter(isGraded);
    const correctCount = questions.filter((q) => isQuestionCorrect(q, dto.answers[q.id])).length;
    const totalCount = questions.length;
    // A quiz of only opinion questions has nothing to score, so it is passed once it is sent.
    const scorePct = totalCount === 0 ? 100 : Math.round((correctCount / totalCount) * 100);
    // What learners said to the questions that have no right answer. Kept on the event for the manager.
    const responses = Object.fromEntries(
      content.questions.filter((q) => !isGraded(q)).flatMap((q) => {
        const value = recordedAnswer(q, dto.answers[q.id]);
        return value === null ? [] : [[q.id, value]];
      }),
    );
    const outcome = personalityOutcome(content.questions, dto.answers);
    // No threshold set (the common case for existing quizzes) means "any
    // score passes" — matches the pre-existing behavior exactly rather than
    // silently failing every quiz written before passingScorePct existed.
    const passMarkPct = content.passingScorePct ?? 0;
    const passed = scorePct >= passMarkPct;
    let revealKey = false;
    const attemptNumber = await this.prisma.$transaction(async (tx) => {
      // One submission at a time per enrollment, so parallel requests cannot
      // each pass the attempt check and go over the cap (same lock as completeLesson).
      await tx.$queryRaw`SELECT 1 FROM "enrollments" WHERE "id" = ${enrollmentId} FOR UPDATE`;
      const { cycleStartedAt: since } = await tx.enrollment.findUniqueOrThrow({ where: { id: enrollmentId }, select: { cycleStartedAt: true } });
      const attemptsMade = await this.attemptsMade(tx, userId, blockId, since);
      const limit = await this.attemptLimit(tx, enrollmentId, blockId, content, since);
      if (!quizAccess(attemptsMade, false, limit, passMarkPct).canSubmit) {
        throw apiError(HttpStatus.CONFLICT, 'attempts_exhausted', 'You used all your attempts for this quiz. Ask your manager for help.');
      }
      const attemptNumber = attemptsMade + 1;
      await tx.learningEvent.create({
        data: {
          orgId,
          userId,
          verb: 'quiz_submitted',
          objectType: 'lesson_block',
          objectId: blockId,
          // `questions` keeps only right or wrong per question (never the answer
          // given); it feeds the question difficulty in course analytics.
          result: { scorePct, correctCount, totalCount, passed, attemptNumber, ...(Object.keys(responses).length > 0 ? { responses } : {}), ...(outcome ? { outcome } : {}), questions: Object.fromEntries(questions.map((q) => [q.id, isQuestionCorrect(q, dto.answers[q.id])])) },
        },
      });
      // A pass is what lets the lesson be completed (see completeLesson).
      if (passed) await tx.blockCompletion.createMany({ data: [{ enrollmentId, blockId }], skipDuplicates: true });
      // The same rule as quiz-answer: a failed try shows no key while the learner can still use it.
      revealKey = quizAccess(attemptNumber, passed, limit, passMarkPct).canSeeAnswers;
      return attemptNumber;
    });

    const topics = new Map<string, { correctCount: number; totalCount: number }>();
    const toReview: { questionId: string; prompt: string; yourAnswerText: string[]; correctAnswerText: string[]; explanation: string }[] = [];
    for (const q of questions) {
      const correct = isQuestionCorrect(q, dto.answers[q.id]);
      const topic = topics.get(q.topic ?? 'General') ?? { correctCount: 0, totalCount: 0 };
      topic.totalCount++;
      if (correct) topic.correctCount++;
      topics.set(q.topic ?? 'General', topic);
      if (!correct) {
        toReview.push({
          questionId: q.id,
          prompt: q.prompt,
          yourAnswerText: givenAnswerText(q, dto.answers[q.id]),
          correctAnswerText: revealKey ? correctAnswerText(q) : [],
          explanation: revealKey ? (q.explanation ?? '') : '',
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
      outcome,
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

  // The only way a lesson becomes complete. The server checks the rules
  // (module order, quizzes passed), writes the events and works out the
  // progress itself; the client sends no percentage and no event. Calling it
  // again for a finished lesson changes nothing.
  // The learner opened a lesson. Only the first open counts; it starts the clock for the lesson's minimum time.
  async openLesson(userId: string, enrollmentId: string, lessonId: string) {
    const owned = await this.prisma.enrollment.findFirst({
      where: { id: enrollmentId, userId, course: { modules: { some: { lessons: { some: { id: lessonId } } } } } },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException('Lesson not found');
    await this.prisma.lessonOpening.createMany({ data: [{ enrollmentId, lessonId }], skipDuplicates: true });
  }

  // The learner confirms an acknowledgement block. Like a passed quiz it leaves a BlockCompletion,
  // and the lesson cannot be completed without it (completionBlocker).
  async acknowledgeBlock(userId: string, enrollmentId: string, lessonId: string, blockId: string) {
    const block = await this.prisma.lessonBlock.findFirst({
      where: { id: blockId, lessonId, type: 'acknowledgement', lesson: { module: { course: { enrollments: { some: { id: enrollmentId, userId } } } } } },
      select: { contentJson: true, lesson: { select: { module: { select: { course: true } } } } },
    });
    if (!block) throw new NotFoundException('Block not found');
    const { course } = block.lesson.module;
    await this.prisma.$transaction(async (tx) => {
      const confirmed = await tx.blockCompletion.createMany({ data: [{ enrollmentId, blockId }], skipDuplicates: true });
      if (confirmed.count === 0) return;
      // The proof (FA2.2.18): who confirmed which words, and when. It outlives the run.
      await tx.acknowledgement.create({
        data: { orgId: course.orgId, userId, courseId: course.id, courseTitle: course.title, courseVersion: course.version, blockId, statement: acknowledgementText(block.contentJson) },
      });
    });
  }

  async completeLesson(userId: string, orgId: string, enrollmentId: string, lessonId: string) {
    const owned = await this.prisma.enrollment.findFirst({
      where: { id: enrollmentId, userId },
      include: { course: { include: courseTreeInclude } },
    });
    if (!owned) throw new NotFoundException('Enrollment not found');
    const course = owned.course;
    if (!course.modules.some((m) => m.lessons.some((l) => l.id === lessonId))) throw new NotFoundException('Lesson not found');

    const updated = await this.prisma.$transaction(async (tx) => {
      // One completion at a time per enrollment, so a double click (or two
      // tabs) records the lesson once.
      await tx.$queryRaw`SELECT 1 FROM "enrollments" WHERE "id" = ${enrollmentId} FOR UPDATE`;
      const enrollment = await tx.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
      const activity = await loadLearnerActivity(tx, userId, [course]);

      if (!activity.completed.has(lessonId)) {
        const doneBlocks = await tx.blockCompletion.findMany({ where: { enrollmentId }, select: { blockId: true } });
        const blocker = completionBlocker(course, lessonId, activity.completed, new Set(doneBlocks.map((b) => b.blockId)));
        const opening = await tx.lessonOpening.findUnique({ where: { enrollmentId_lessonId: { enrollmentId, lessonId } } });
        if (blocker?.code === 'lesson_locked') {
          throw apiError(HttpStatus.CONFLICT, 'lesson_locked', 'Finish the earlier modules first.');
        }
        if (blocker) {
          throw apiError(HttpStatus.CONFLICT, 'blocks_incomplete', 'Pass the quiz or confirm the acknowledgement in this lesson first.', { blockIds: blocker.blockIds });
        }
        // FA2.1.7: a lesson counts only once it was viewed. The minimum time runs from that first open.
        if (!opening) throw apiError(HttpStatus.CONFLICT, 'lesson_not_opened', 'Open the lesson before you finish it.');
        const lessonBlocks = course.modules.flatMap((m) => m.lessons).find((l) => l.id === lessonId)!.blocks;
        const minSeconds = lessonMinSeconds(lessonBlocks);
        if (minSeconds > 0) {
          const remainingSeconds = minimumTimeLeft(minSeconds, opening.openedAt, new Date());
          if (remainingSeconds > 0) {
            throw apiError(HttpStatus.CONFLICT, 'minimum_time', `Take a little more time with this lesson. You can finish it in ${remainingSeconds} seconds.`, { retryAfterSeconds: remainingSeconds });
          }
        }
        await tx.learningEvent.create({ data: { orgId, userId, verb: 'lesson_completed', objectType: 'lesson', objectId: lessonId } });
        activity.completed.add(lessonId);
      }

      // A finished run stays finished: lessons added later belong to the next run.
      if (enrollment.status === EnrollmentStatus.completed) return enrollment;

      const now = new Date();
      const progressPct = enrollmentProgress(course, activity.completed);
      const status = progressPct >= 100 ? EnrollmentStatus.completed : EnrollmentStatus.in_progress;
      if (status === EnrollmentStatus.completed) {
        await tx.learningEvent.create({ data: { orgId, userId, verb: 'course_completed', objectType: 'course', objectId: course.id } });
      }
      return tx.enrollment.update({
        where: { id: enrollmentId },
        data: {
          progressPct,
          status,
          startedAt: enrollment.startedAt ?? now,
          completedAt: status === EnrollmentStatus.completed ? now : null,
        },
      });
    });

    // Reaching 100% is when a certificate becomes due (if its conditions hold).
    const certificate = updated.status === EnrollmentStatus.completed ? await this.certificates.issueIfEligible(enrollmentId) : null;
    return { ...updated, certificateId: certificate?.id ?? null };
  }

  // A manager or admin gives one learner more attempts on a quiz that has a
  // limit. The course is resolved through CASL first (Enrollment has no org_id),
  // so a grant can only reach learners of the caller's own company.
  async grantQuizAttempts(ability: AppAbility, orgId: string, grantedById: string, courseId: string, enrollmentId: string, dto: GrantQuizAttemptsDto) {
    await this.courses.findCourseOrThrow(ability, courseId, 'read');
    const enrollment = await this.prisma.enrollment.findFirst({ where: { id: enrollmentId, courseId }, select: { id: true, userId: true } });
    if (!enrollment) throw new NotFoundException('Enrollment not found');
    const block = await this.prisma.lessonBlock.findFirst({
      where: { id: dto.blockId, type: 'quiz', lesson: { module: { courseId } } },
      select: { contentJson: true },
    });
    if (!block) throw new NotFoundException('Quiz not found');
    if (!isQuizContent(block.contentJson) || quizAttemptLimit(block.contentJson, 0) === 0) {
      throw apiError(HttpStatus.CONFLICT, 'quiz_unlimited', 'This quiz has no attempt limit, so there is nothing to grant.');
    }
    const grant = await this.prisma.quizAttemptGrant.create({
      data: { enrollmentId, blockId: dto.blockId, extraAttempts: dto.extraAttempts, reason: dto.reason, grantedById },
    });
    await this.audit.log({
      orgId,
      userId: grantedById,
      action: 'quiz.attempts_granted',
      objectType: 'enrollment',
      objectId: enrollmentId,
      details: { blockId: dto.blockId, learnerId: enrollment.userId, extraAttempts: dto.extraAttempts, reason: dto.reason ?? null },
    });
    return { id: grant.id, extraAttempts: grant.extraAttempts };
  }

  // Manager/admin view of who's enrolled in a course — scoped by resolving
  // the course through CASL first (Enrollment itself carries no org_id).
  async findEnrollmentsForCourse(ability: AppAbility, courseId: string) {
    await this.courses.findCourseOrThrow(ability, courseId, 'read');
    const enrollments = await this.prisma.enrollment.findMany({
      where: { courseId },
      include: { user: { select: { id: true, name: true, email: true } } },
    });

    // Only quizzes with an attempt limit matter here: they are the ones a
    // manager can give more attempts on (see grantQuizAttempts).
    const blocks = await this.prisma.lessonBlock.findMany({
      where: { type: 'quiz', lesson: { module: { courseId } } },
      select: { id: true, contentJson: true, lesson: { select: { title: true } } },
    });
    const limited = blocks.flatMap((b) => (isQuizContent(b.contentJson) && quizAttemptLimit(b.contentJson, 0) > 0 ? [{ id: b.id, title: b.lesson.title, content: b.contentJson }] : []));
    if (limited.length === 0) return enrollments.map((e) => ({ ...e, quizzes: [] }));

    const blockIds = limited.map((b) => b.id);
    const [attemptRows, grantRows] = await Promise.all([
      this.prisma.learningEvent.groupBy({
        by: ['userId', 'objectId'],
        where: { verb: 'quiz_submitted', objectId: { in: blockIds }, OR: enrollments.map((e) => ({ userId: e.userId, createdAt: { gte: e.cycleStartedAt } })) },
        _count: { _all: true },
      }),
      this.prisma.quizAttemptGrant.groupBy({
        by: ['enrollmentId', 'blockId'],
        where: { blockId: { in: blockIds }, OR: enrollments.map((e) => ({ enrollmentId: e.id, createdAt: { gte: e.cycleStartedAt } })) },
        _sum: { extraAttempts: true },
      }),
    ]);
    const used = new Map(attemptRows.map((r) => [`${r.userId}:${r.objectId}`, r._count._all]));
    const granted = new Map(grantRows.map((r) => [`${r.enrollmentId}:${r.blockId}`, r._sum.extraAttempts ?? 0]));
    return enrollments.map((e) => ({
      ...e,
      quizzes: limited.map((b) => ({
        blockId: b.id,
        lessonTitle: b.title,
        used: used.get(`${e.userId}:${b.id}`) ?? 0,
        limit: quizAttemptLimit(b.content, granted.get(`${e.id}:${b.id}`) ?? 0),
      })),
    }));
  }
}
