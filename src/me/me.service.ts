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
import { effectiveRole } from '../users/role-name';
import { REDIS_CLIENT } from '../redis/redis.module';
import { StorageService } from '../storage/storage.service';
import { DeleteMeDto } from './dto/delete-me.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { DATA_EXPORT_QUEUE, EXPORT_LINK_DAYS, exportLinkKey, PURGE_AFTER_DAYS } from './me.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class MeService {
  private readonly logger = new Logger(MeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly company: CompanyService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    @InjectQueue(DATA_EXPORT_QUEUE) private readonly exportQueue: Queue<{ userId: string }>,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async get(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { organization: true, userRoles: { include: { role: true } }, teamMemberships: { select: { team: { select: { id: true, name: true } } }, orderBy: { team: { name: 'asc' } } } },
    });
    return {
      id: user.id,
      orgId: user.orgId,
      name: user.name,
      email: user.email,
      role: effectiveRole(user.userRoles.map((ur) => ur.role)),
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
    return this.redis.get(exportLinkKey(createHash('sha256').update(token).digest('hex')));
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
    if (await this.ownsContent(userId)) {
      throw apiError(HttpStatus.CONFLICT, 'owns_content', 'Hand over your courses and assignments to another admin first.');
    }
    await this.prisma.user.update({ where: { id: userId }, data: { deletedAt: new Date() } });
    await this.sessions.revokeAll(userId);
    await this.audit.log({ orgId: user.orgId, userId, action: 'user.deleted', objectType: 'user', objectId: userId });
  }

  private async ownsContent(userId: string) {
    const [courses, assignments, invites] = await Promise.all([
      this.prisma.course.count({ where: { createdBy: userId } }),
      this.prisma.assignment.count({ where: { createdBy: userId } }),
      this.prisma.invite.count({ where: { invitedById: userId } }),
    ]);
    return courses + assignments + invites > 0;
  }

  // One person at a time, so one that fails does not keep everyone else (in
  // every company) stored; it is tried again the next night. A company that is
  // being deleted is left to its own purge.
  @Cron('0 3 * * *')
  async purgeDeleted() {
    const cutoff = new Date(Date.now() - PURGE_AFTER_DAYS * DAY_MS);
    const users = await this.prisma.user.findMany({
      where: { deletedAt: { lt: cutoff }, organization: { deletionRequestedAt: null } },
      select: { id: true, orgId: true, email: true },
    });
    let purged = 0;
    for (const user of users) {
      try {
        await this.purge(user);
        purged++;
      } catch (err) {
        this.logger.error(`Purge of account ${user.id} failed: ${(err as Error).message}`);
      }
    }
    if (users.length) this.logger.log(`Purged ${purged} of ${users.length} deleted account(s)`);
  }

  private async purge({ id, orgId, email }: { id: string; orgId: string; email: string }) {
    // Files first: once the row is gone, nothing would try them again.
    await this.storage.deletePrefix(`exports/${id}/`);
    // Courses, assignments, invites and events do not cascade from the user.
    // The company keeps the first three, so they get a new owner.
    const heir = (await this.ownsContent(id)) ? await this.heirOf(orgId) : null;
    const handOver = heir
      ? [
          // Raw, so that a change of owner does not move updatedAt.
          this.prisma.$executeRaw`UPDATE courses SET created_by = ${heir} WHERE created_by = ${id}`,
          this.prisma.assignment.updateMany({ where: { createdBy: id }, data: { createdBy: heir } }),
          this.prisma.invite.updateMany({ where: { invitedById: id }, data: { invitedById: heir } }),
        ]
      : [];
    await this.prisma.$transaction([
      ...handOver,
      // The person's own invitation holds their name and address.
      this.prisma.invite.deleteMany({ where: { orgId, email: email.toLowerCase() } }),
      this.prisma.learningEvent.deleteMany({ where: { userId: id } }),
      this.prisma.user.delete({ where: { id } }),
    ]);
    await this.audit.log({ orgId, userId: id, action: 'user.purged', objectType: 'user', objectId: id });
  }

  // The company owner, else an active administrator, else a stand-in account
  // that nobody can sign in to.
  private async heirOf(orgId: string) {
    const { ownerId } = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { ownerId: true } });
    const active = { orgId, deletedAt: null, deactivatedAt: null };
    const heir =
      (await this.prisma.user.findFirst({ where: { ...active, id: ownerId ?? '' }, select: { id: true } })) ??
      (await this.prisma.user.findFirst({
        where: { ...active, userRoles: { some: { role: { name: 'admin', orgId: null } } } },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      }));
    if (heir) return heir.id;
    const email = `former-member-${orgId}@erased.invalid`;
    const standIn = await this.prisma.user.upsert({
      where: { email },
      create: { orgId, email, name: 'Former member', passwordHash: '', deactivatedAt: new Date() },
      update: {},
      select: { id: true },
    });
    return standIn.id;
  }
}
