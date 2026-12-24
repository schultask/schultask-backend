import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import type { Organization } from '@prisma/client';
import { randomUUID } from 'crypto';
import { apiError } from '../common/api-error';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { UpdateCompanyDto } from './dto/update-company.dto';
import { UpdatePrivacyDto } from './dto/update-privacy.dto';
import { resolveGuardrails } from '../ai/agent/guardrail-config';

const MAX_LOGO_BYTES = 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

const validTimeZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

@Injectable()
export class CompanyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
  ) {}

  // Public address of the company logo (it is not secret: it appears in
  // emails and on the public verify page). The version query busts caches
  // when the logo is replaced.
  logoUrl(org: Pick<Organization, 'id' | 'logoKey' | 'logoUpdatedAt'>) {
    if (!org.logoKey) return null;
    const api = this.config.get<string>('API_PUBLIC_URL', 'http://localhost:3001');
    return `${api}/company/logo/${org.id}?v=${org.logoUpdatedAt?.getTime() ?? 0}`;
  }

  private settings(org: Organization) {
    return {
      name: org.name,
      logoUrl: this.logoUrl(org),
      defaultLanguage: org.defaultLanguage === 'de' ? ('de' as const) : ('en' as const),
      timeZone: org.timeZone,
      contactEmail: org.contactEmail ?? '',
      certificateSigner: { name: org.signerName ?? '', title: org.signerTitle ?? '' },
      defaults: { remindersOn: org.defaultRemindersOn, quizPassMarkPct: org.defaultQuizPassMarkPct },
    };
  }

  async get(orgId: string) {
    return this.settings(await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } }));
  }

  async update(orgId: string, dto: UpdateCompanyDto) {
    if (dto.timeZone !== undefined && !validTimeZone(dto.timeZone)) {
      throw new BadRequestException('Unknown time zone');
    }
    const org = await this.prisma.organization.update({
      where: { id: orgId },
      data: {
        name: dto.name?.trim(),
        defaultLanguage: dto.defaultLanguage,
        timeZone: dto.timeZone,
        contactEmail: dto.contactEmail === undefined ? undefined : dto.contactEmail.trim() || null,
        // null (not '') so certificates fall back to the course author
        signerName: dto.certificateSigner?.name === undefined ? undefined : dto.certificateSigner.name.trim() || null,
        signerTitle: dto.certificateSigner?.title === undefined ? undefined : dto.certificateSigner.title.trim() || null,
        defaultRemindersOn: dto.defaults?.remindersOn,
        defaultQuizPassMarkPct: dto.defaults?.quizPassMarkPct,
      },
    });
    return this.settings(org);
  }

  async setLogo(orgId: string, file: Express.Multer.File) {
    if (file.size > MAX_LOGO_BYTES) {
      throw apiError(HttpStatus.PAYLOAD_TOO_LARGE, 'logo_too_large', 'The logo is larger than 1 MB.');
    }
    const isPng = file.mimetype === 'image/png' && file.buffer.subarray(0, 4).equals(PNG_MAGIC);
    const isSvg = file.mimetype === 'image/svg+xml' && /<svg[\s>]/i.test(file.buffer.toString('utf8', 0, 2048));
    if (!isPng && !isSvg) throw new BadRequestException('Use a PNG or SVG file.');

    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    const key = `logos/${orgId}/${randomUUID()}.${isPng ? 'png' : 'svg'}`;
    await this.storage.putObject(key, file.buffer, file.mimetype);
    const updated = await this.prisma.organization.update({ where: { id: orgId }, data: { logoKey: key, logoUpdatedAt: new Date() } });
    // Only after the row points at the new object, like course thumbnails.
    if (org.logoKey) await this.storage.deleteObject(org.logoKey);
    return { logoUrl: this.logoUrl(updated) };
  }

  async logoStream(orgId: string) {
    const org = await this.prisma.organization.findUnique({ where: { id: orgId } });
    if (!org?.logoKey) throw new NotFoundException('Not Found');
    const [stream, contentType] = await Promise.all([this.storage.getObjectStream(org.logoKey), this.storage.getContentType(org.logoKey)]);
    return { stream, contentType };
  }

  // Who processes the data and where. The same for every company, and
  // public (FA5.2.4): the AI provider is part of the list.
  subprocessors() {
    const region = this.config.get<string>('HOSTING_REGION', 'Germany');
    const mode = this.config.get<string>('AI_PROVIDER_MODE') === 'eu_hosted' ? ('eu_hosted' as const) : ('test' as const);
    return {
      hosting: {
        region,
        processors: [
          { name: 'Schultask hosting', purpose: 'Application and database', region },
          { name: 'Email delivery', purpose: 'Assignment and reminder emails', region: 'EU' },
          ...(this.config.get<string>('CLOUDFLARE_TUNNEL')
            ? [{ name: 'Cloudflare', purpose: 'Tunnel between the internet and our servers. All web traffic passes through it.', region: 'Worldwide' }]
            : []),
          ...(this.config.get<string>('OPENSERP_URL')
            ? [{ name: 'Web search (self-hosted)', purpose: 'AI chat searches the web when a company switches it on. Only the short search words leave our servers.', region }]
            : []),
        ],
      },
      aiProvider: { name: mode === 'eu_hosted' ? 'EU-hosted AI service' : 'Development AI service', mode },
    };
  }

  private privacy(org: Organization) {
    return {
      ...this.subprocessors(),
      retentionMonths: org.retentionMonths,
      ai: {
        draftingEnabled: org.aiDraftingEnabled,
        uploadedDocumentsAllowed: org.aiUploadedDocumentsAllowed,
        webSearchEnabled: org.aiWebSearchEnabled,
        guardrails: resolveGuardrails(org.aiGuardrails),
        // False when the server has no search service set up: the switch then does nothing.
        webSearchAvailable: Boolean(this.config.get<string>('OPENSERP_URL')),
      },
      // False when the server has no picture service key: the switch then does nothing.
      imageSearch: { enabled: org.imageSearchEnabled, available: Boolean(this.config.get<string>('PIXABAY_API_KEY')) },
      leaderboard: { enabled: org.leaderboardEnabled, policy: org.leaderboardPolicy },
      publicCertificateVerification: org.publicCertificateVerification,
      namedResultsForManagers: org.managersSeeNamedResults,
    };
  }

  async getPrivacy(orgId: string) {
    return this.privacy(await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } }));
  }

  async updatePrivacy(orgId: string, dto: UpdatePrivacyDto) {
    // The guardrail settings are merged into what is stored and checked again, so a partial update keeps the rest.
    const guardrails = dto.ai?.guardrails
      ? resolveGuardrails({ ...resolveGuardrails((await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { aiGuardrails: true } })).aiGuardrails), ...dto.ai.guardrails })
      : undefined;
    const org = await this.prisma.organization.update({
      where: { id: orgId },
      data: {
        retentionMonths: dto.retentionMonths,
        aiDraftingEnabled: dto.ai?.draftingEnabled,
        aiUploadedDocumentsAllowed: dto.ai?.uploadedDocumentsAllowed,
        aiWebSearchEnabled: dto.ai?.webSearchEnabled,
        aiGuardrails: guardrails,
        imageSearchEnabled: dto.imageSearch?.enabled,
        leaderboardEnabled: dto.leaderboard?.enabled,
        leaderboardPolicy: dto.leaderboard?.policy,
        publicCertificateVerification: dto.publicCertificateVerification,
        managersSeeNamedResults: dto.namedResultsForManagers,
      },
    });
    return this.privacy(org);
  }

  // Newest first, with the person's name. Former members keep their rows.
  async aiGuardrailLog(orgId: string) {
    const rows = await this.prisma.aiGuardrailEvent.findMany({ where: { orgId }, orderBy: { createdAt: 'desc' }, take: 200 });
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, name: true } });
    const names = new Map(users.map((u) => [u.id, u.name]));
    return rows.map((r) => ({ id: r.id, createdAt: r.createdAt.toISOString(), user: names.get(r.userId) ?? 'Former member', tool: r.tool, rule: r.rule, detail: r.detail }));
  }

  async aiDraftsLog(orgId: string) {
    const rows = await this.prisma.aiDraftLog.findMany({ where: { orgId }, orderBy: { createdAt: 'desc' }, take: 100 });
    const names = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdBy))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
    );
    return rows.map((r) => ({
      id: r.id,
      courseId: r.courseId ?? '',
      courseTitle: r.courseTitle,
      createdAt: r.createdAt.toISOString(),
      createdBy: names.get(r.createdBy) ?? 'Former member',
      usedUploadedDocument: r.usedUploadedDocument,
    }));
  }

  // Retention: past the company's retention window, what a learner answered
  // and when they did it inside a lesson is dropped from old events (scores,
  // answers, context). The fact that a lesson or course was completed stays,
  // since progress and certificates depend on it.
  @Cron('30 3 * * *')
  async applyRetention() {
    const orgs = await this.prisma.organization.findMany({ select: { id: true, retentionMonths: true } });
    for (const org of orgs) {
      const cutoff = new Date(Date.now() - org.retentionMonths * MONTH_MS);
      await this.prisma.$executeRaw`UPDATE learning_events SET result = NULL, context = NULL
        WHERE org_id = ${org.id} AND created_at < ${cutoff} AND (result IS NOT NULL OR context IS NOT NULL)`;
    }
  }
}
