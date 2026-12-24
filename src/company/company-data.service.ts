import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Cron } from '@nestjs/schedule';
import archiver from 'archiver';
import * as bcrypt from 'bcrypt';
import { Queue } from 'bullmq';
import { createHash, randomBytes, randomUUID } from 'crypto';
import type Redis from 'ioredis';
import { PassThrough } from 'stream';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import { rateLimit } from '../common/rate-limit';
import { MailService } from '../mail/mail.service';
import { EXPORT_LINK_DAYS, exportLinkKey } from '../me/me.constants';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.module';
import { StorageService } from '../storage/storage.service';
import { BACKUP_RETENTION_DAYS, COMPANY_DATA_QUEUE } from './company-data.constants';
import { DeleteCompanyDto } from './dto/delete-company.dto';

const BATCH = 5000;

// Export and deletion of a whole company (FA5.2.1).
@Injectable()
export class CompanyDataService {
  private readonly logger = new Logger(CompanyDataService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    @InjectQueue(COMPANY_DATA_QUEUE) private readonly queue: Queue,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async requestExport(orgId: string, userId: string) {
    await rateLimit(this.redis, `company-export:${orgId}`, 1, 3600);
    await this.queue.add('export', { orgId, userId }, { attempts: 3, backoff: { type: 'exponential', delay: 10000 }, removeOnComplete: true });
    await this.audit.log({ orgId, userId, action: 'company.export_requested' });
    return { status: 'requested' as const, emailedWithinMinutes: 15, linkValidDays: EXPORT_LINK_DAYS };
  }

  // Locks everyone out now, then a background job removes all rows and files.
  // Only the person who owns the company can do it, and must prove it with
  // the company name and their password.
  async requestDeletion(orgId: string, userId: string, dto: DeleteCompanyDto) {
    const [org, user, isAdmin] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } }),
      this.prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      this.prisma.userRole.count({ where: { userId, role: { name: 'admin', orgId: null } } }),
    ]);
    if (org.isCatalog || !isAdmin || (org.ownerId && org.ownerId !== userId)) {
      throw apiError(HttpStatus.FORBIDDEN, 'owner_only', 'Only the company owner can delete the company.');
    }
    if (dto.confirmName.trim().toLowerCase() !== org.name.trim().toLowerCase()) {
      throw apiError(HttpStatus.BAD_REQUEST, 'confirm_name_mismatch', 'The name does not match your company.');
    }
    if (!(await bcrypt.compare(dto.password, user.passwordHash))) {
      throw apiError(HttpStatus.BAD_REQUEST, 'wrong_password', 'The password is wrong.');
    }
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.organization.update({ where: { id: orgId }, data: { deletionRequestedAt: now } }),
      this.prisma.user.updateMany({ where: { orgId, deletedAt: null }, data: { deletedAt: now } }),
    ]);
    await this.queue.add('purge', { orgId }, { attempts: 5, backoff: { type: 'exponential', delay: 10000 }, removeOnComplete: true });
    this.logger.log(`Company ${orgId} deletion requested`);
    return { status: 'deleted' as const, backupsClearedWithinDays: BACKUP_RETENTION_DAYS };
  }

  // Safety net for a purge job that failed or was lost.
  @Cron('30 3 * * *')
  async sweep() {
    const orgs = await this.prisma.organization.findMany({ where: { deletionRequestedAt: { not: null } }, select: { id: true } });
    for (const { id } of orgs) {
      // One company that fails must not keep the others stored.
      await this.purge(id).catch((err: Error) => this.logger.error(`Purge of company ${id} failed: ${err.message}`));
    }
  }

  async purge(orgId: string) {
    const org = await this.prisma.organization.findUnique({ where: { id: orgId } });
    if (!org?.deletionRequestedAt) return;
    const users = await this.prisma.user.findMany({ where: { orgId }, select: { id: true } });
    const userIds = users.map((u) => u.id);

    // Files first: their keys are found through the rows that are removed next.
    const [thumbnails, blocks] = await Promise.all([
      this.prisma.course.findMany({ where: { orgId, thumbnailKey: { not: null } }, select: { thumbnailKey: true } }),
      this.prisma.lessonBlock.findMany({ where: { contentKey: { not: null }, lesson: { module: { course: { orgId } } } }, select: { contentKey: true } }),
    ]);
    const keys = [...thumbnails.map((c) => c.thumbnailKey), ...blocks.map((b) => b.contentKey), org.logoKey].filter((k): k is string => !!k);
    for (const key of keys) await this.storage.deleteObject(key).catch(() => undefined);
    for (const prefix of [`reports/${orgId}/`, `exports/orgs/${orgId}/`, ...userIds.map((id) => `exports/${id}/`)]) await this.storage.deletePrefix(prefix);

    const where = { orgId };
    await this.prisma.learningEvent.deleteMany({ where });
    await this.prisma.notification.deleteMany({ where });
    await this.prisma.certificate.deleteMany({ where });
    await this.prisma.assignment.deleteMany({ where });
    await this.prisma.course.deleteMany({ where });
    await this.prisma.team.deleteMany({ where });
    for (const model of ['invite', 'invoice', 'addon', 'seatRequest', 'aiDraftLog', 'aiAttachment', 'aiUsage', 'aiGuardrailEvent', 'auditLog', 'dailyActiveUsers'] as const) {
      await (this.prisma[model] as unknown as { deleteMany(args: { where: { orgId: string } }): Promise<unknown> }).deleteMany({ where });
    }
    await this.prisma.organization.update({ where: { id: orgId }, data: { ownerId: null } });
    await this.prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
    await this.prisma.user.deleteMany({ where });
    await this.prisma.organization.delete({ where: { id: orgId } });
    this.logger.log(`Company ${orgId} purged`);
  }

  // One ZIP: data.json with every table of the company, and its uploaded
  // files under files/. Never contains password hashes or link tokens.
  async buildExport(orgId: string, userId: string) {
    const requester = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!requester) return;
    const data = await this.collect(orgId);
    const fileKeys = [
      ...data.courses.map((c) => c.thumbnailKey),
      ...data.courses.flatMap((c) => c.modules.flatMap((m) => m.lessons.flatMap((l) => l.blocks.map((b) => b.contentKey)))),
      data.organization.logoKey,
    ].filter((k): k is string => !!k);

    const key = `exports/orgs/${orgId}/${randomUUID()}.zip`;
    const out = new PassThrough();
    const upload = this.storage.putStream(key, out, 'application/zip');
    const zip = archiver('zip', { zlib: { level: 6 } });
    zip.on('error', (err) => out.destroy(err));
    zip.pipe(out);
    zip.append(JSON.stringify({ exportedAt: new Date().toISOString(), ...data }, null, 2), { name: 'data.json' });
    for (const fileKey of fileKeys) {
      const stream = await this.storage.getObjectStream(fileKey).catch(() => null);
      if (!stream) continue;
      await new Promise<void>((resolve) => {
        stream.once('end', resolve).once('error', resolve);
        zip.append(stream, { name: `files/${fileKey}` });
      });
    }
    await zip.finalize();
    await upload;

    const token = randomBytes(32).toString('base64url');
    await this.redis.set(exportLinkKey(createHash('sha256').update(token).digest('hex')), key, 'EX', EXPORT_LINK_DAYS * 24 * 3600);
    const api = this.config.get<string>('API_PUBLIC_URL', 'http://localhost:3001');
    await this.mail.send({
      to: requester.email,
      subject: 'Your company data export from Schultask',
      button: 'Download export',
      text: `The export of all your company data is ready. The link works for ${EXPORT_LINK_DAYS} days:\n\n${api}/me/export/download/${token}\n`,
    });
    this.logger.log(`Company export ready for ${orgId}`);
  }

  private async collect(orgId: string) {
    const where = { orgId };
    const viaUser = { user: { orgId } };
    const [organization, users, roles, teams, invites, courses, assignments, enrollments, lessonNotes, certificates, notifications, dailyActiveUsers, courseStats, auditLogs, invoices, addons, seatRequests, aiDraftLogs, acknowledgements] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } }),
      this.prisma.user.findMany({ where, omit: { passwordHash: true }, include: { userRoles: true, teamMemberships: true } }),
      this.prisma.role.findMany({ where, include: { rolePermissions: { include: { permission: true } } } }),
      this.prisma.team.findMany({ where }),
      this.prisma.invite.findMany({ where, omit: { tokenHash: true } }),
      this.prisma.course.findMany({ where, include: { modules: { include: { lessons: { include: { blocks: true } } } } } }),
      this.prisma.assignment.findMany({ where, include: { targets: true } }),
      this.prisma.enrollment.findMany({ where: viaUser }),
      this.prisma.lessonNote.findMany({ where: viaUser }),
      this.prisma.certificate.findMany({ where }),
      this.prisma.notification.findMany({ where }),
      this.prisma.dailyActiveUsers.findMany({ where }),
      this.prisma.courseCompletionStats.findMany({ where: { course: { orgId } } }),
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'asc' } }),
      this.prisma.invoice.findMany({ where }),
      this.prisma.addon.findMany({ where }),
      this.prisma.seatRequest.findMany({ where }),
      this.prisma.aiDraftLog.findMany({ where }),
      this.prisma.acknowledgement.findMany({ where }),
    ]);
    const learningEvents = [];
    for (let cursor: string | undefined; ; ) {
      const page = await this.prisma.learningEvent.findMany({ where, orderBy: { id: 'asc' }, take: BATCH, ...(cursor && { cursor: { id: cursor }, skip: 1 }) });
      learningEvents.push(...page);
      if (page.length < BATCH) break;
      cursor = page[page.length - 1].id;
    }
    return { organization, users, roles, teams, invites, courses, assignments, enrollments, lessonNotes, certificates, notifications, learningEvents, dailyActiveUsers, courseCompletionStats: courseStats, auditLogs, invoices, addons, seatRequests, aiDraftLogs, acknowledgements };
  }
}
