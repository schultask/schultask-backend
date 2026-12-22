import type { Prisma } from '@prisma/client';
import type { CourseTree } from './learner-course';

// The service's client or the client of a running transaction.
type Db = Prisma.TransactionClient;

export const courseTreeInclude = {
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

const BEGINNING = new Date(0);

// When each of the learner's current runs of these courses began (Enrollment.cycleStartedAt). A course
// they are not enrolled in counts from the beginning.
export async function cycleStarts(prisma: Db, userId: string, courseIds: string[]) {
  const rows = await prisma.enrollment.findMany({ where: { userId, courseId: { in: courseIds } }, select: { courseId: true, cycleStartedAt: true } });
  return new Map(rows.map((r) => [r.courseId, r.cycleStartedAt]));
}

// Lessons the learner finished (from the lesson_completed events the server
// writes in AssignmentsService.completeLesson) and how many times they
// submitted each quiz block and how many extra attempts they were granted, for the given courses. One query each, whatever
// the number of courses.
export async function loadLearnerActivity(prisma: Db, userId: string, courses: CourseTree[]) {
  // Only what happened in the current run of each course counts (see Enrollment.cycleStartedAt).
  const starts = await cycleStarts(prisma, userId, courses.map((c) => c.id));
  const inRun = (pick: (c: CourseTree) => string[], field: 'objectId' | 'blockId') =>
    courses.map((c) => ({ [field]: { in: pick(c) }, createdAt: { gte: starts.get(c.id) ?? BEGINNING } }));
  const lessonsOf = (c: CourseTree) => c.modules.flatMap((m) => m.lessons.map((l) => l.id));
  const quizzesOf = (c: CourseTree) => c.modules.flatMap((m) => m.lessons.flatMap((l) => l.blocks.filter((b) => b.type === 'quiz').map((b) => b.id)));
  const [completedRows, attemptRows, grantRows] = await Promise.all([
    prisma.learningEvent.findMany({
      where: { userId, verb: 'lesson_completed', objectType: 'lesson', OR: inRun(lessonsOf, 'objectId') },
      distinct: ['objectId'],
      select: { objectId: true },
    }),
    prisma.learningEvent.groupBy({
      by: ['objectId'],
      where: { userId, verb: 'quiz_submitted', OR: inRun(quizzesOf, 'objectId') },
      _count: { _all: true },
    }),
    prisma.quizAttemptGrant.groupBy({
      by: ['blockId'],
      where: { enrollment: { userId }, OR: inRun(quizzesOf, 'blockId') },
      _sum: { extraAttempts: true },
    }),
  ]);
  return {
    completed: new Set(completedRows.map((r) => r.objectId)),
    attempts: new Map(attemptRows.map((r) => [r.objectId, r._count._all])),
    // Extra attempts a manager granted this learner, per quiz block.
    granted: new Map(grantRows.map((r) => [r.blockId, r._sum.extraAttempts ?? 0])),
  };
}

// Consecutive days, ending today (or yesterday if nothing happened yet
// today), on which the learner has at least one learning event.
export async function streakDays(prisma: Db, userId: string) {
  const since = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
  const events = await prisma.learningEvent.findMany({
    where: { userId, createdAt: { gte: since } },
    select: { createdAt: true },
  });
  const days = new Set(events.map((e) => e.createdAt.toISOString().slice(0, 10)));
  const cursor = new Date();
  if (!days.has(cursor.toISOString().slice(0, 10))) cursor.setUTCDate(cursor.getUTCDate() - 1);
  let streak = 0;
  while (days.has(cursor.toISOString().slice(0, 10))) {
    streak++;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return streak;
}
