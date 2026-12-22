import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

// Entries are only ever added: there is no update or delete path here, and a
// database trigger rejects edits (see the teams_named_results_audit migration).
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  // Never throws: a failed audit write must not undo or block the change it
  // describes, but it is logged loudly.
  async log(entry: { orgId: string; userId: string; action: string; objectType?: string; objectId?: string; details?: Prisma.InputJsonValue }) {
    try {
      await this.prisma.auditLog.create({ data: entry });
    } catch (err) {
      this.logger.error(`Audit write failed for ${entry.action}: ${(err as Error).message}`);
    }
  }

  async list(orgId: string, page = 1) {
    const pageSize = 50;
    const [total, rows] = await Promise.all([
      this.prisma.auditLog.count({ where: { orgId } }),
      this.prisma.auditLog.findMany({ where: { orgId }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
    ]);
    const actors = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
    );
    return {
      items: rows.map((r) => ({
        id: r.id,
        action: r.action,
        actor: { id: r.userId, name: actors.get(r.userId) ?? null },
        objectType: r.objectType,
        objectId: r.objectId,
        details: r.details,
        createdAt: r.createdAt.toISOString(),
      })),
      total,
      page,
      pageSize,
    };
  }
}
