import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { addMonths } from './add-months';

// FA3.1.5: a mandatory course repeats at its interval. "Mandatory" means the learner was assigned it.
// Once `repeatEveryMonths` have passed since the learner completed the course, the enrollment starts
// a new run: progress is cleared, the old certificate is kept as a record of the earlier run, and the
// learner is told. Running it again changes nothing for a run that has already restarted.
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

    let restarted = 0;
    for (const e of due.filter((x) => mandatory.has(`${x.userId}:${x.courseId}`))) {
      const done = await this.prisma.$transaction(async (tx) => {
        // The status and completion date are part of the match, so a second run (or a learner who
        // already restarted) matches nothing.
        const moved = await tx.enrollment.updateMany({
          where: { id: e.id, status: 'completed', completedAt: e.completedAt },
          data: { status: 'not_started', progressPct: 0, startedAt: null, completedAt: null, cycleStartedAt: now },
        });
        if (moved.count === 0) return false;
        await tx.certificate.updateMany({ where: { enrollmentId: e.id }, data: { enrollmentId: null } });
        await tx.blockCompletion.deleteMany({ where: { enrollmentId: e.id } });
        await tx.lessonOpening.deleteMany({ where: { enrollmentId: e.id } });
        return true;
      });
      if (!done) continue;
      restarted++;
      await this.notifications.notifyAssigned(e.user.orgId, e.course, null, [{ id: e.id, userId: e.userId }]);
    }
    return restarted;
  }
}
