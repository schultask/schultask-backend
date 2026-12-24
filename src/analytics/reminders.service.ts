import { isFromEarlierRun } from '../assignments/runs';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { MailService } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.module';
import { SendRemindersDto } from './dto/send-reminders.dto';

const DAY_SECONDS = 24 * 60 * 60;

// Admin-started "remind overdue people". One reminder per person and course
// per day, so pressing the button twice does not mail anyone twice.
@Injectable()
export class RemindersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async send(orgId: string, dto: SendRemindersDto) {
    const today = new Date(new Date().toISOString().slice(0, 10));
    const targets = await this.prisma.assignmentTarget.findMany({
      where: {
        assignment: { orgId, dueDate: { lt: today }, ...(dto.scope === 'people' && dto.courseId && { courseId: dto.courseId }) },
        user: { deletedAt: null, deactivatedAt: null, ...(dto.scope === 'people' && { id: { in: dto.userIds ?? [] } }) },
      },
      include: { user: { select: { email: true } }, assignment: { include: { course: { select: { id: true, title: true } } } } },
    });
    if (targets.length === 0) return { sent: 0 };

    const enrollments = await this.prisma.enrollment.findMany({
      where: { OR: targets.map((t) => ({ userId: t.userId, courseId: t.assignment.courseId })) },
    });
    const open = new Map(enrollments.filter((e) => e.status !== 'completed').map((e) => [`${e.userId}:${e.courseId}`, e]));

    const origin = this.config.get<string>('FRONTEND_ORIGIN', 'http://localhost:3000');
    let sent = 0;
    for (const t of targets) {
      const enrollment = open.get(`${t.userId}:${t.assignment.courseId}`);
      if (!enrollment || isFromEarlierRun(t.assignment.dueDate, enrollment)) continue;
      const fresh = await this.redis.set(`reminder:${t.userId}:${t.assignment.courseId}`, '1', 'EX', DAY_SECONDS, 'NX');
      if (!fresh) continue;
      const link = `/courses/${enrollment.id}`;
      await this.notifications.create([
        { orgId, userId: t.userId, type: 'overdue', course: t.assignment.course, dueDate: t.assignment.dueDate, link },
      ]);
      await this.mail.send({
        to: t.user.email,
        subject: `Reminder: ${t.assignment.course.title}`,
        button: 'Continue course',
        text: `"${t.assignment.course.title}" was due on ${t.assignment.dueDate!.toISOString().slice(0, 10)}. Please finish it soon.\n\n${origin}${link}\n`,
      });
      sent++;
    }
    return { sent };
  }
}
