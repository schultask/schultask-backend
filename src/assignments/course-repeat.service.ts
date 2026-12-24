import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { addMonths } from './add-months';
import { startNewRun } from './runs';

const DAY_MS = 24 * 60 * 60 * 1000;
// How long a learner has for a repeat, and when the reminder starts.
const REPEAT_DUE_DAYS = 30;
const REPEAT_REMIND_DAYS = 7;

// FA3.1.5: a mandatory course repeats at its interval. "Mandatory" means the learner was assigned it.
// Once `repeatEveryMonths` have passed since the learner completed the course, the enrollment starts
// a new run with its own due date, and the learner is told. Running it again changes nothing for a run
// that has already restarted.
@Injectable()
export class CourseRepeatService {
  private readonly logger = new Logger(CourseRepeatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  @Cron('45 3 * * *')
  async runDaily() {
    const restarted = await this.restartDueCourses();
    this.logger.log(`Repeating courses: ${restarted} restarted`);
  }

  async restartDueCourses(now = new Date()): Promise<number> {
    const completed = await this.prisma.enrollment.findMany({
      where: {
        status: 'completed',
        completedAt: { not: null },
        course: { status: 'published', repeatEveryMonths: { not: null } },
        user: { deletedAt: null, deactivatedAt: null },
      },
      include: { course: { select: { id: true, title: true, repeatEveryMonths: true } }, user: { select: { orgId: true } } },
    });
    const due = completed.filter((e) => addMonths(e.completedAt!, e.course.repeatEveryMonths!) <= now);
    if (due.length === 0) return 0;

    const assigned = await this.prisma.assignmentTarget.findMany({
      where: { userId: { in: due.map((e) => e.userId) }, assignment: { courseId: { in: due.map((e) => e.courseId) } } },
      select: { userId: true, assignment: { select: { courseId: true } } },
    });
    const mandatory = new Set(assigned.map((a) => `${a.userId}:${a.assignment.courseId}`));

    // The repeat is a real assignment, so it has a due date and shows up in lists, reminders and overdue
    // counts like any other. Restarting and assigning share one transaction, so a run never restarts
    // without its due date.
    const dueDate = new Date(new Date(now.getTime() + REPEAT_DUE_DAYS * DAY_MS).toISOString().slice(0, 10));
    const toRestart = due.filter((x) => mandatory.has(`${x.userId}:${x.courseId}`));
    let count = 0;
    for (const courseId of new Set(toRestart.map((e) => e.courseId))) {
      const { course, user } = toRestart.find((e) => e.courseId === courseId)!;
      const restarted = await this.prisma.$transaction(async (tx) => {
        const runs: typeof toRestart = [];
        for (const e of toRestart.filter((x) => x.courseId === courseId)) {
          if (await startNewRun(tx, e, now)) runs.push(e);
        }
        if (runs.length === 0) return runs;
        const previous = await tx.assignment.findFirstOrThrow({ where: { courseId, orgId: user.orgId }, orderBy: { createdAt: 'desc' } });
        await tx.assignment.create({
          data: {
            orgId: user.orgId,
            courseId,
            createdBy: previous.createdBy,
            dueDate,
            targetLabel: 'Repeat',
            remindDaysBefore: REPEAT_REMIND_DAYS,
            targets: { createMany: { data: runs.map((e) => ({ userId: e.userId })) } },
          },
        });
        return runs;
      });
      if (restarted.length === 0) continue;
      count += restarted.length;
      await this.notifications.notifyAssigned(user.orgId, course, dueDate, restarted.map((e) => ({ id: e.id, userId: e.userId })));
    }
    return count;
  }
}
