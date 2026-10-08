import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Cron } from '@nestjs/schedule';
import { Queue } from 'bullmq';
import { createHash } from 'crypto';
import type Redis from 'ioredis';
import { AuditService } from '../audit/audit.service';
import { SessionService } from '../auth/session.service';
import { apiError } from '../common/api-error';
import { rateLimit } from '../common/rate-limit';
import { CompanyService } from '../company/company.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.module';
import { DeleteMeDto } from './dto/delete-me.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { DATA_EXPORT_QUEUE, EXPORT_LINK_DAYS, PURGE_AFTER_DAYS } from './me.constants';

const ROLE_ORDER = ['admin', 'manager', 'learner'] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class MeService {
  private readonly logger = new Logger(MeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly company: CompanyService,
    private readonly audit: AuditService,
    @InjectQueue(DATA_EXPORT_QUEUE) private readonly exportQueue: Queue<{ userId: string }>,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async get(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { organization: true, userRoles: { include: { role: true } }, teamMemberships: { select: { team: { select: { id: true, name: true } } }, orderBy: { team: { name: 'asc' } } } },
    });
    const names = user.userRoles.map((ur) => ur.role.name);
    return {
      id: user.id,
      orgId: user.orgId,
      name: user.name,
      email: user.email,
      role: ROLE_ORDER.find((r) => names.includes(r)) ?? 'learner',
      language: user.language === 'de' ? ('de' as const) : ('en' as const),
      team: user.teamMemberships[0]?.team ?? null,
      org: { id: user.organization.id, name: user.organization.name, logoUrl: this.company.logoUrl(user.organization) },
      leaderboardOptIn: user.leaderboardOptIn,
      notifications: {
        assignmentEmails: user.notifyAssignmentEmails,
        reminders: user.notifyReminders,
        weeklySummary: user.notifyWeeklySummary,
      },
    };
  }

  async update(userId: string, dto: UpdateMeDto) {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        name: dto.name,
        language: dto.language,
        leaderboardOptIn: dto.leaderboardOptIn,
        notifyAssignmentEmails: dto.notifications?.assignmentEmails,
        notifyReminders: dto.notifications?.reminders,
        notifyWeeklySummary: dto.notifications?.weeklySummary,
      },
    });
    return this.get(userId);
  }

  // The export is built in the background and mailed as a link, so the
  // request returns at once. One request per hour per person.
  async requestExport(userId: string) {
    await rateLimit(this.redis, `data-export:${userId}`, 1, 3600);
    await this.exportQueue.add('export', { userId }, { attempts: 3, backoff: { type: 'exponential', delay: 10000 }, removeOnComplete: true });
    return { status: 'requested' as const, emailedWithinMinutes: 10, linkValidDays: EXPORT_LINK_DAYS };
  }

  async exportKeyFor(token: string) {
    return this.redis.get(`export:${createHash('sha256').update(token).digest('hex')}`);
  }

  // Soft delete: the account stops working now and is purged after
  // PURGE_AFTER_DAYS. Certificates stay verifiable (name no longer shown).
  // Refused while the account still owns courses, assignments or invites,
  // since those need an owner.
  async remove(userId: string, dto: DeleteMeDto) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (dto.confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()) {
      throw apiError(HttpStatus.BAD_REQUEST, 'confirm_email_mismatch', 'The email does not match your account.');
    }
    const [courses, assignments, invites] = await Promise.all([
      this.prisma.course.count({ where: { createdBy: userId } }),
      this.prisma.assignment.count({ where: { createdBy: userId } }),
      this.prisma.invite.count({ where: { invitedById: userId } }),
    ]);
    if (courses + assignments + invites > 0) {
      throw apiError(HttpStatus.CONFLICT, 'owns_content', 'Hand over your courses and assignments to another admin first.');
    }
    await this.prisma.user.update({ where: { id: userId }, data: { deletedAt: new Date() } });
    await this.sessions.revokeAll(userId);
    await this.audit.log({ orgId: user.orgId, userId, action: 'user.deleted', objectType: 'user', objectId: userId });
  }

  @Cron('0 3 * * *')
  async purgeDeleted() {
    const cutoff = new Date(Date.now() - PURGE_AFTER_DAYS * DAY_MS);
    const users = await this.prisma.user.findMany({ where: { deletedAt: { lt: cutoff } }, select: { id: true, orgId: true } });
    for (const { id, orgId } of users) {
      // Events have no cascade (they are an append-only log), so they go
      // first; the rest of the learner's rows cascade from the user.
      await this.prisma.$transaction([
        this.prisma.learningEvent.deleteMany({ where: { userId: id } }),
        this.prisma.user.delete({ where: { id } }),
      ]);
      await this.audit.log({ orgId, userId: id, action: 'user.purged', objectType: 'user', objectId: id });
    }
    if (users.length) this.logger.log(`Purged ${users.length} deleted account(s)`);
  }
}
