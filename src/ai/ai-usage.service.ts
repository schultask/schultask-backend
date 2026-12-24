import { HttpStatus, Injectable } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { PrismaService } from '../prisma/prisma.service';
import { LlmService } from './llm.service';

export type AiUsageKind = 'draft' | 'chat' | 'suggest' | 'search';

// First day (UTC) of the month `now` is in, and of the month after it.
export function usageMonth(now = new Date()) {
  return {
    month: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    next: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

// The company's monthly AI allowance (FA1.2.9). A request is one thing a
// person starts: a course draft, a chat turn, a lesson suggestion. It is
// counted when it starts, so a draft that is already running is never cut
// off half way.
@Injectable()
export class AiUsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
  ) {}

  // Counts one request, or rejects it when the month's allowance is used up.
  // Two requests at the same moment can both pass the check, so the count
  // can end a little above the limit; it is a cost cap, not a hard quota.
  async consume(orgId: string, kind: AiUsageKind) {
    this.llm.assertConfigured();
    const { month, next } = usageMonth();
    const [org, used] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { aiMonthlyLimit: true } }),
      this.prisma.aiUsage.aggregate({ where: { orgId, month }, _sum: { requests: true } }),
    ]);
    if (org.aiMonthlyLimit !== null && (used._sum.requests ?? 0) >= org.aiMonthlyLimit) {
      throw apiError(HttpStatus.TOO_MANY_REQUESTS, 'ai_limit_reached', `Your company has used its AI requests for this month. New requests work again on ${next.toISOString().slice(0, 10)}.`, {
        retryAfterSeconds: Math.ceil((next.getTime() - Date.now()) / 1000),
      });
    }
    await this.prisma.aiUsage.upsert({
      where: { orgId_month_kind: { orgId, month, kind } },
      create: { orgId, month, kind, requests: 1 },
      update: { requests: { increment: 1 } },
    });
  }

  // What the admin sees: this month's use against the limit.
  async summary(orgId: string) {
    const { month, next } = usageMonth();
    const [org, rows] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { aiMonthlyLimit: true } }),
      this.prisma.aiUsage.findMany({ where: { orgId, month } }),
    ]);
    return {
      month: month.toISOString().slice(0, 10),
      resetsOn: next.toISOString().slice(0, 10),
      limit: org.aiMonthlyLimit,
      used: rows.reduce((sum, r) => sum + r.requests, 0),
      byKind: Object.fromEntries(rows.map((r) => [r.kind, r.requests])),
    };
  }
}
