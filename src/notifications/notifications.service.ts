import { isFromEarlierRun } from '../assignments/runs';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { NotificationType } from '@prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';

const WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export type NewNotification = {
  orgId: string;
  userId: string;
  type: NotificationType;
  course: { id: string; title: string };
  dueDate?: Date | null;
  link: string;
};

const isoDate = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
  ) {}

  // Last 10 entries of the last 30 days; unreadCount covers the whole window.
  async list(userId: string) {
    const since = new Date(Date.now() - WINDOW_DAYS * DAY_MS);
    const where = { userId, createdAt: { gte: since } };
    const [items, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, take: 10 }),
      this.prisma.notification.count({ where: { ...where, readAt: null } }),
    ]);
    return {
      unreadCount,
      items: items.map((n) => ({
        id: n.id,
        type: n.type,
        courseId: n.courseId,
        courseTitle: n.courseTitle,
        dueDate: isoDate(n.dueDate),
        createdAt: n.createdAt.toISOString(),
        readAt: n.readAt?.toISOString() ?? null,
        link: n.link,
      })),
    };
  }

  async markRead(userId: string, id: string) {
    await this.prisma.notification.updateMany({ where: { id, userId, readAt: null }, data: { readAt: new Date() } });
  }

  async markAllRead(userId: string) {
    await this.prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
  }

  // Stores the entries (skipping ones already stored) and returns the ones
  // that were new, so callers only email what is actually new.
  async create(entries: NewNotification[]) {
    if (entries.length === 0) return [];
    return this.prisma.notification.createManyAndReturn({
      data: entries.map((e) => ({
        orgId: e.orgId,
        userId: e.userId,
        type: e.type,
        courseId: e.course.id,
        courseTitle: e.course.title,
        dueDate: e.dueDate ?? null,
        link: e.link,
      })),
      skipDuplicates: true,
    });
  }

  private url(link: string) {
    return this.config.get<string>('FRONTEND_ORIGIN', 'http://localhost:3000') + link;
  }

  private async emailUsers(
    userIds: string[],
    pref: 'notifyAssignmentEmails' | 'notifyReminders',
    compose: (userId: string) => { subject: string; text: string; button?: string },
  ) {
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds }, deletedAt: null, deactivatedAt: null, [pref]: true },
      select: { id: true, email: true },
    });
    for (const user of users) await this.mail.send({ to: user.email, ...compose(user.id) });
  }

  async notifyAssigned(
    orgId: string,
    course: { id: string; title: string },
    dueDate: Date | null,
    enrollments: { id: string; userId: string }[],
  ) {
    const links = new Map(enrollments.map((e) => [e.userId, `/courses/${e.id}`]));
    const created = await this.create(
      enrollments.map((e) => ({ orgId, userId: e.userId, type: 'assigned' as const, course, dueDate, link: links.get(e.userId)! })),
    );
    await this.emailUsers(created.map((n) => n.userId), 'notifyAssignmentEmails', (userId) => ({
      subject: `New course assigned: ${course.title}`,
      button: 'Start course',
      text: `You have a new course: "${course.title}".${dueDate ? ` Please finish it by ${isoDate(dueDate)}.` : ''}\n\n${this.url(links.get(userId)!)}\n`,
    }));
  }

  async notifyCertificateReady(orgId: string, userId: string, course: { id: string; title: string }, enrollmentId: string) {
    await this.create([{ orgId, userId, type: 'certificate_ready', course, link: `/courses/${enrollmentId}/complete` }]);
  }

  // Daily: within the assignment's reminder window -> due_soon, past due and
  // unfinished -> overdue. One notification per assignment due date, however often this runs.
  @Cron('0 7 * * *')
  async sendDueReminders() {
    const today = new Date(new Date().toISOString().slice(0, 10));
    const targets = await this.prisma.assignmentTarget.findMany({
      where: { assignment: { dueDate: { not: null } }, user: { deletedAt: null, deactivatedAt: null } },
      include: { assignment: { include: { course: { select: { id: true, title: true } } } } },
    });
    if (targets.length === 0) return;

    const enrollments = await this.prisma.enrollment.findMany({
      where: { OR: targets.map((t) => ({ userId: t.userId, courseId: t.assignment.courseId })) },
    });
    const byPair = new Map(enrollments.map((e) => [`${e.userId}:${e.courseId}`, e]));

    const entries: NewNotification[] = [];
    for (const { userId, assignment } of targets) {
      const enrollment = byPair.get(`${userId}:${assignment.courseId}`);
      // A due date from before the learner's current run (a repeated course) is not theirs to miss.
      if (!enrollment || enrollment.status === 'completed' || !assignment.dueDate || isFromEarlierRun(assignment.dueDate, enrollment)) continue;
      const daysLeft = Math.round((assignment.dueDate.getTime() - today.getTime()) / DAY_MS);
      const overdue = daysLeft < 0;
      if (!overdue && (assignment.remindDaysBefore === null || daysLeft > assignment.remindDaysBefore)) continue;
      entries.push({
        orgId: assignment.orgId,
        userId,
        type: overdue ? 'overdue' : 'due_soon',
        course: assignment.course,
        dueDate: assignment.dueDate,
        link: `/courses/${enrollment.id}`,
      });
    }
    const created = await this.create(entries);
    const byKey = new Map(created.map((n) => [n.id, n]));
    for (const n of byKey.values()) {
      await this.emailUsers([n.userId], 'notifyReminders', () => ({
        subject: n.type === 'overdue' ? `Overdue: ${n.courseTitle}` : `Due soon: ${n.courseTitle}`,
        button: 'Continue course',
        text: `"${n.courseTitle}" ${n.type === 'overdue' ? 'was due on' : 'is due on'} ${isoDate(n.dueDate)}.\n\n${this.url(n.link)}\n`,
      }));
    }
    this.logger.log(`Reminders: ${created.length} new`);
  }
}
