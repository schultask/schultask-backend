import { MIN_GROUP_ANONYMOUS } from '../company/named-results.service';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, createHmac, randomBytes, randomUUID } from 'crypto';
import ExcelJS from 'exceljs';
import type Redis from 'ioredis';
import { apiError } from '../common/api-error';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.module';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../storage/storage.service';
import { ExportReportDto } from './dto/export-report.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
const LINK_TTL_SECONDS = 48 * 60 * 60;
const EMAIL_ABOVE_ROWS = 10000;
const MAX_ROWS = 100000;
const isoDay = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');

type Table = { headers: string[]; rows: (string | number)[][] };

@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  private since(period: ExportReportDto['period']) {
    const days = { last_30_days: 30, last_90_days: 90, last_12_months: 365, all_time: 0 }[period];
    return days ? new Date(new Date().toISOString().slice(0, 10)).getTime() - days * DAY_MS : null;
  }

  // A stable stand-in for a person: same person, same label, in every report
  // of the org, but nothing that identifies them.
  private pseudonym(orgId: string, userId: string) {
    return 'Learner ' + createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET')).update(`${orgId}:${userId}`).digest('hex').slice(0, 6).toUpperCase();
  }

  async export(orgId: string, requester: { id: string; email?: string }, allowRealNames: boolean, dto: ExportReportDto) {
    if (!dto.pseudonymise) {
      if (!allowRealNames) throw apiError(HttpStatus.FORBIDDEN, 'audit_role_required', 'Real names are only for people allowed to see named results.');
      await this.audit.log({
        orgId, userId: requester.id, action: 'report.exported_real_names', objectType: 'report', details: { type: dto.type, period: dto.period, teamId: dto.teamId ?? null, courseId: dto.courseId ?? null },
      });
    }

    const table = await this.build(orgId, dto, allowRealNames);
    if (table.rows.length === 0) return { status: 'empty' as const };

    const { buffer, extension, contentType } = await this.render(table, dto.format);
    const fileName = `${dto.type.replace(/_/g, '-')}-${new Date().toISOString().slice(0, 10)}.${extension}`;
    const key = `reports/${orgId}/${randomUUID()}.${extension}`;
    await this.storage.putObject(key, buffer, contentType);

    const token = randomBytes(32).toString('base64url');
    await this.redis.set(this.tokenKey(token), JSON.stringify({ key, fileName, contentType }), 'EX', LINK_TTL_SECONDS);
    const downloadUrl = `${this.config.get<string>('API_PUBLIC_URL', 'http://localhost:3001')}/reports/download/${token}`;

    if (table.rows.length > EMAIL_ABOVE_ROWS) {
      const user = await this.prisma.user.findUniqueOrThrow({ where: { id: requester.id }, select: { email: true } });
      await this.mail.send({ to: user.email, subject: 'Your Schultask report is ready', button: 'Download report', text: `Your report is ready. The link works for 48 hours:\n\n${downloadUrl}\n` });
      return { status: 'emailed' as const, reason: 'over_10000_rows' as const };
    }
    return {
      status: 'ready' as const,
      fileName,
      sizeBytes: buffer.length,
      downloadUrl,
      expiresAt: new Date(Date.now() + LINK_TTL_SECONDS * 1000).toISOString(),
    };
  }

  async fileFor(token: string) {
    const raw = await this.redis.get(this.tokenKey(token));
    if (!raw) return null;
    const meta = JSON.parse(raw) as { key: string; fileName: string; contentType: string };
    return { ...meta, stream: await this.storage.getObjectStream(meta.key) };
  }

  private tokenKey(token: string) {
    return `report:${createHash('sha256').update(token).digest('hex')}`;
  }

  private async build(orgId: string, dto: ExportReportDto, namedResults: boolean): Promise<Table> {
    const since = this.since(dto.period);
    const sinceDate = since === null ? null : new Date(since);

    // Without named results, a pseudonym in a course a few people take still points at a person, so
    // those courses are left out (FA3.2.5).
    let visible: Set<string> | null = null;
    if (!namedResults) {
      const sizes = await this.prisma.enrollment.groupBy({ by: ['courseId'], where: { course: { orgId } }, _count: { _all: true } });
      visible = new Set(sizes.filter((s) => s._count._all >= MIN_GROUP_ANONYMOUS).map((s) => s.courseId));
    }
    const listed = <T extends { courseId: string }>(list: T[]) => (visible ? list.filter((row) => visible.has(row.courseId)) : list);

    if (dto.type === 'acknowledgements') {
      const rows = await this.prisma.acknowledgement.findMany({
        where: {
          orgId,
          user: { deletedAt: null, ...(dto.teamId && { teamMemberships: { some: { teamId: dto.teamId } } }) },
          ...(sinceDate && { confirmedAt: { gte: sinceDate } }),
          ...(dto.courseId && { courseId: dto.courseId }),
        },
        include: { user: { select: { name: true, email: true } } },
        orderBy: { confirmedAt: 'desc' },
        take: MAX_ROWS,
      });
      return {
        headers: ['Person', 'Email', 'Course', 'Course version', 'Confirmed statement', 'Confirmed at'],
        rows: listed(rows).map((a) => [
          dto.pseudonymise ? this.pseudonym(orgId, a.userId) : a.user.name,
          dto.pseudonymise ? '' : a.user.email,
          a.courseTitle,
          a.courseVersion,
          a.statement,
          a.confirmedAt.toISOString(),
        ]),
      };
    }

    if (dto.type === 'certificate_register') {
      const certs = await this.prisma.certificate.findMany({
        where: {
          orgId,
          ...(sinceDate && { completedAt: { gte: sinceDate } }),
          ...(dto.courseId && { courseId: dto.courseId }),
          ...(dto.teamId && { user: { teamMemberships: { some: { teamId: dto.teamId } } } }),
        },
        orderBy: { completedAt: 'desc' },
        take: MAX_ROWS,
      });
      return {
        headers: ['Certificate', 'Holder', 'Course', 'Completed', 'Valid until', 'Status', 'Quiz score %'],
        rows: listed(certs).map((c) => [
          // The number opens the public check page, which shows the name.
          dto.pseudonymise ? '' : c.id,
          c.userId ? (dto.pseudonymise ? this.pseudonym(orgId, c.userId) : c.holderName) : 'Name removed',
          c.courseTitle,
          isoDay(c.completedAt),
          isoDay(c.validUntil),
          c.revokedAt ? 'revoked' : c.validUntil && c.validUntil < new Date(isoDay(new Date())) ? 'expired' : 'valid',
          c.quizScorePct ?? '',
        ]),
      };
    }

    const enrollmentWhere: Prisma.EnrollmentWhereInput = {
      course: { orgId, ...(dto.courseId && { id: dto.courseId }) },
      user: { deletedAt: null, deactivatedAt: null, ...(dto.teamId && { teamMemberships: { some: { teamId: dto.teamId } } }) },
      ...(sinceDate && { OR: [{ startedAt: { gte: sinceDate } }, { completedAt: { gte: sinceDate } }] }),
    };

    if (dto.type === 'completion_by_course') {
      const enrollments = await this.prisma.enrollment.findMany({
        where: enrollmentWhere,
        select: { courseId: true, status: true, progressPct: true, course: { select: { title: true, status: true } } },
        take: MAX_ROWS,
      });
      const byCourse = new Map<string, { title: string; status: string; enrolled: number; completed: number; progress: number }>();
      for (const e of enrollments) {
        const row = byCourse.get(e.courseId) ?? { title: e.course.title, status: e.course.status, enrolled: 0, completed: 0, progress: 0 };
        row.enrolled++;
        row.progress += e.progressPct;
        if (e.status === 'completed') row.completed++;
        byCourse.set(e.courseId, row);
      }
      return {
        headers: ['Course', 'Status', 'Enrolled', 'Completed', 'Completion %', 'Average progress %'],
        rows: [...byCourse.values()]
          // A total over a few people is those people's results (FA3.2.5).
          .filter((row) => namedResults || row.enrolled >= MIN_GROUP_ANONYMOUS)
          .sort((a, b) => b.enrolled - a.enrolled)
          .map((r) => [r.title, r.status, r.enrolled, r.completed, Math.round((r.completed / r.enrolled) * 100), Math.round(r.progress / r.enrolled)]),
      };
    }

    const enrollments = await this.prisma.enrollment.findMany({
      where: enrollmentWhere,
      include: { user: { select: { id: true, name: true, email: true, teamMemberships: { select: { team: { select: { name: true } } } } } }, course: { select: { title: true } } },
      orderBy: [{ course: { title: 'asc' } }, { user: { name: 'asc' } }],
      take: MAX_ROWS,
    });
    const dueDates = new Map(
      (
        await this.prisma.assignmentTarget.findMany({
          where: { assignment: { orgId, courseId: { in: [...new Set(enrollments.map((e) => e.courseId))] } }, userId: { in: [...new Set(enrollments.map((e) => e.userId))] } },
          select: { userId: true, assignment: { select: { courseId: true, dueDate: true } } },
        })
      )
        // A repeated course has several; the latest one is the current run's.
        .sort((a, b) => (a.assignment.dueDate?.getTime() ?? 0) - (b.assignment.dueDate?.getTime() ?? 0))
        .map((t) => [`${t.userId}:${t.assignment.courseId}`, t.assignment.dueDate]),
    );
    return {
      headers: ['Person', 'Email', 'Team', 'Course', 'Status', 'Progress %', 'Started', 'Completed', 'Due date'],
      rows: listed(enrollments).map((e) => [
        dto.pseudonymise ? this.pseudonym(orgId, e.userId) : e.user.name,
        dto.pseudonymise ? '' : e.user.email,
        e.user.teamMemberships.map((m) => m.team.name).sort().join(', '),
        e.course.title,
        e.status,
        e.progressPct,
        isoDay(e.startedAt),
        isoDay(e.completedAt),
        isoDay(dueDates.get(`${e.userId}:${e.courseId}`) ?? null),
      ]),
    };
  }

  private async render(table: Table, format: 'csv' | 'xlsx') {
    if (format === 'xlsx') {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Report');
      sheet.addRow(table.headers).font = { bold: true };
      for (const row of table.rows) sheet.addRow(row);
      sheet.columns.forEach((c) => (c.width = 22));
      return {
        buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
        extension: 'xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      };
    }
    // A cell that starts with = + - or @ is made inert so a spreadsheet
    // never runs it as a formula (CSV injection); real values never need to.
    const cell = (value: string | number) => {
      const text = typeof value === 'string' && /^[=+\-@]/.test(value) ? `'${value}` : String(value);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const csv = [table.headers, ...table.rows].map((row) => row.map(cell).join(',')).join('\n') + '\n';
    return { buffer: Buffer.from('﻿' + csv), extension: 'csv', contentType: 'text/csv; charset=utf-8' };
  }
}
