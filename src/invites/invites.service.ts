import { BadRequestException, HttpStatus, Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import { PasswordPolicyService } from '../auth/password-policy.service';
import { SessionService } from '../auth/session.service';
import { apiError } from '../common/api-error';
import { CompanyService } from '../company/company.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { AcceptInviteDto } from './dto/accept-invite.dto';
import { CreateInvitesDto } from './dto/create-invites.dto';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

@Injectable()
export class InvitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly company: CompanyService,
    private readonly sessions: SessionService,
    private readonly passwords: PasswordPolicyService,
  ) {}

  async create(orgId: string, inviterId: string, dto: CreateInvitesDto) {
    const [org, inviter] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } }),
      this.prisma.user.findUniqueOrThrow({ where: { id: inviterId } }),
    ]);
    const origin = this.config.get<string>('FRONTEND_ORIGIN', 'http://localhost:3000');

    const teamIds = [...new Set(dto.invites.flatMap((i) => (i.teamId ? [i.teamId] : [])))];
    if (teamIds.length) {
      const known = await this.prisma.team.count({ where: { id: { in: teamIds }, orgId } });
      if (known !== teamIds.length) throw new BadRequestException('One or more teams are invalid for this organization');
    }

    // Seats: active accounts use one; a pending invite holds one until it is
    // accepted or expires, so accepting can never push the org over its plan.
    const [activeUsers, pendingInvites] = await Promise.all([
      this.prisma.user.count({ where: { orgId, deletedAt: null } }),
      this.prisma.invite.count({ where: { orgId, acceptedAt: null, expiresAt: { gt: new Date() } } }),
    ]);
    let seatsLeft = org.seatLimit - activeUsers - pendingInvites;

    let sent = 0;
    const skipped: { email: string; reason: 'already_member' | 'seat_limit' }[] = [];
    const seen = new Set<string>();

    for (const item of dto.invites) {
      const email = item.email.trim().toLowerCase();
      if (seen.has(email)) continue;
      seen.add(email);

      // Emails are globally unique (one account per address), so a member of
      // any org blocks the invite.
      const member = await this.prisma.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
      });
      if (member) {
        skipped.push({ email, reason: 'already_member' });
        continue;
      }

      // Re-inviting replaces the pending invite, so it keeps its own seat.
      const replacing = await this.prisma.invite.count({ where: { orgId, email, acceptedAt: null, expiresAt: { gt: new Date() } } });
      if (!replacing && seatsLeft <= 0) {
        skipped.push({ email, reason: 'seat_limit' });
        continue;
      }
      if (!replacing) seatsLeft--;

      const token = randomBytes(32).toString('base64url');
      await this.prisma.$transaction([
        this.prisma.invite.deleteMany({ where: { orgId, email, acceptedAt: null } }),
        this.prisma.invite.create({
          data: {
            orgId,
            email,
            name: item.name,
            role: item.role,
            teamId: item.teamId,
            invitedById: inviterId,
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + INVITE_TTL_MS),
          },
        }),
      ]);
      await this.mail.send({
        to: email,
        subject: `${inviter.name} invited you to ${org.name} on Schultask`,
        text: `${inviter.name} invited you to join ${org.name} on Schultask.\n\nAccept the invite (valid for 7 days):\n\n${origin}/invite/${token}\n`,
      });
      sent++;
    }
    // Nothing could be sent because the plan is full: tell the UI to offer more seats.
    if (sent === 0 && skipped.length > 0 && skipped.every((s) => s.reason === 'seat_limit')) {
      throw apiError(HttpStatus.CONFLICT, 'seat_limit', 'Your plan has no free seats left.');
    }
    return { sent, skipped };
  }

  async preview(token: string) {
    const invite = await this.findPending(token);
    const [org, inviter] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({ where: { id: invite.orgId } }),
      this.prisma.user.findUniqueOrThrow({ where: { id: invite.invitedById } }),
    ]);
    return {
      company: { name: org.name, logoUrl: this.company.logoUrl(org) },
      inviter: { name: inviter.name },
      email: invite.email,
      role: invite.role,
      expiresAt: invite.expiresAt.toISOString(),
    };
  }

  async accept(token: string, dto: AcceptInviteDto) {
    const invite = await this.findPending(token);
    await this.passwords.assertAcceptable(dto.password);

    const role = await this.prisma.role.findFirst({ where: { orgId: null, name: invite.role } });
    if (!role) {
      throw new InternalServerErrorException('System roles are not seeded — run `pnpm prisma:seed` first');
    }
    const passwordHash = await bcrypt.hash(dto.password, 10);

    try {
      const user = await this.prisma.$transaction(async (tx) => {
        // Claim the invite first: the conditional update lets exactly one of
        // two concurrent accepts through.
        const claimed = await tx.invite.updateMany({
          where: { id: invite.id, acceptedAt: null },
          data: { acceptedAt: new Date() },
        });
        if (claimed.count !== 1) throw this.gone();
        const created = await tx.user.create({
          data: { orgId: invite.orgId, email: invite.email, name: dto.name, passwordHash, teamId: invite.teamId },
        });
        await tx.userRole.create({ data: { userId: created.id, roleId: role.id } });
        return created;
      });
      return this.sessions.issue(user.id, user.orgId);
    } catch (err) {
      // The address registered elsewhere after the invite went out.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw this.gone();
      throw err;
    }
  }

  // Unknown, expired and already-used tokens are indistinguishable: one 410.
  private async findPending(token: string) {
    const invite = await this.prisma.invite.findUnique({ where: { tokenHash: hashToken(token) } });
    if (!invite || invite.acceptedAt || invite.expiresAt <= new Date()) throw this.gone();
    return invite;
  }

  private gone() {
    return apiError(HttpStatus.GONE, 'invite_unavailable', 'This invite expired. Ask your admin for a new one.');
  }
}
