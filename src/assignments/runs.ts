import type { Prisma } from '@prisma/client';

// One enrollment holds the learner's current run of a course. What a run proved is kept outside it
// (Certificate, Acknowledgement), so starting the next run can clear the progress.
export async function startNewRun(tx: Prisma.TransactionClient, enrollment: { id: string; completedAt: Date | null }, now: Date) {
  // The status and completion date are part of the match, so a second caller matches nothing.
  const moved = await tx.enrollment.updateMany({
    where: { id: enrollment.id, status: 'completed', completedAt: enrollment.completedAt },
    data: { status: 'not_started', progressPct: 0, startedAt: null, completedAt: null, cycleStartedAt: now },
  });
  if (moved.count === 0) return false;
  await tx.certificate.updateMany({ where: { enrollmentId: enrollment.id }, data: { enrollmentId: null } });
  await tx.blockCompletion.deleteMany({ where: { enrollmentId: enrollment.id } });
  await tx.lessonOpening.deleteMany({ where: { enrollmentId: enrollment.id } });
  return true;
}

// A due date from before the current run started was met (or belonged to) an earlier run. Days, not
// instants: an assignment due today must count for a run that started today.
export function isFromEarlierRun(dueDate: Date | null, enrollment: { cycleStartedAt: Date } | undefined) {
  return !!dueDate && !!enrollment && dueDate.toISOString().slice(0, 10) < enrollment.cycleStartedAt.toISOString().slice(0, 10);
}
