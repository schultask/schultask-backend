import { Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { createHash, randomBytes, randomUUID } from 'crypto';
import type Redis from 'ioredis';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.module';
import { StorageService } from '../storage/storage.service';
import { DATA_EXPORT_QUEUE, EXPORT_LINK_DAYS, exportLinkKey } from './me.constants';

// Builds the person's own data as one JSON file, stores it, and emails a
// link that works for EXPORT_LINK_DAYS. Contains only what the person
// produced or is described by: never the password hash.
@Processor(DATA_EXPORT_QUEUE)
export class DataExportProcessor extends WorkerHost {
  private readonly logger = new Logger(DataExportProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    super();
  }

  async process(job: Job<{ userId: string }>) {
    const { userId } = job.data;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true, name: true, email: true, language: true, createdAt: true, leaderboardOptIn: true,
        notifyAssignmentEmails: true, notifyReminders: true, notifyWeeklySummary: true,
        enrollments: { select: { courseId: true, status: true, progressPct: true, startedAt: true, completedAt: true, course: { select: { title: true } } } },
        lessonNotes: { select: { lessonId: true, body: true, updatedAt: true } },
        certificates: { select: { id: true, courseTitle: true, completedAt: true, validUntil: true, quizScorePct: true } },
        acknowledgements: { select: { courseTitle: true, courseVersion: true, statement: true, confirmedAt: true } },
        notifications: { select: { type: true, courseTitle: true, dueDate: true, createdAt: true, readAt: true } },
      },
    });
    if (!user) return;
    const events = await this.prisma.learningEvent.findMany({
      where: { userId },
      select: { verb: true, objectType: true, objectId: true, result: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });

    const key = `exports/${userId}/${randomUUID()}.json`;
    const body = Buffer.from(JSON.stringify({ exportedAt: new Date().toISOString(), profile: user, learningEvents: events }, null, 2));
    await this.storage.putObject(key, body, 'application/json');

    const token = randomBytes(32).toString('base64url');
    await this.redis.set(exportLinkKey(createHash('sha256').update(token).digest('hex')), key, 'EX', EXPORT_LINK_DAYS * 24 * 3600);
    const api = this.config.get<string>('API_PUBLIC_URL', 'http://localhost:3001');
    await this.mail.send({
      to: user.email,
      subject: 'Your Schultask data export',
      button: 'Download export',
      text: `Your data export is ready. The link works for ${EXPORT_LINK_DAYS} days:\n\n${api}/me/export/download/${token}\n`,
    });
    this.logger.log(`Export ready for user ${userId}`);
  }
}

export { DATA_EXPORT_QUEUE };
