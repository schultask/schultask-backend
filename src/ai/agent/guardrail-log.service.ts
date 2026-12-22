import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { GuardrailRule } from './guardrails';

export type GuardrailTool = 'web_search' | 'read_web_page' | 'reply';

// Writes one row for each thing a guardrail blocked or removed, with the person who was chatting.
// Logging must never break the chat, so a failed write is only reported to the server log.
@Injectable()
export class GuardrailLogService {
  private readonly logger = new Logger(GuardrailLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(orgId: string, userId: string, tool: GuardrailTool, rule: GuardrailRule, detail = ''): Promise<void> {
    try {
      await this.prisma.aiGuardrailEvent.create({ data: { orgId, userId, tool, rule, detail: detail.slice(0, 120) } });
    } catch (error) {
      this.logger.error(`Could not write a guardrail event: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
