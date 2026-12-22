import {
  ConflictException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import type Redis from 'ioredis';
import { apiError } from '../common/api-error';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.module';
import { SignupDto } from './dto/signup.dto';
import { LoginDto } from './dto/login.dto';
import { OneTimeTokenService } from './one-time-token.service';
import { PasswordPolicyService } from './password-policy.service';
import { SessionService } from './session.service';

const MAX_LOGIN_FAILURES = 5;
// Failures counted per email alone, from any address. Higher than the per-address
// limit so one attacker cannot lock a victim out by typing wrong passwords, but
// still low enough to stop a guesser spread over many addresses.
const MAX_LOGIN_FAILURES_ANY_IP = 50;
const loginFailKey = (email: string) => `login-fails:${email.toLowerCase()}`;
const LOGIN_LOCK_SECONDS = 15 * 60;
const MAGIC_LINK_TTL_SECONDS = 15 * 60;
const RESET_TTL_SECONDS = 60 * 60;
const RESEND_AFTER_SECONDS = 30;

// Compared against when the email is unknown, so a miss costs the same bcrypt
// time as a wrong password and response time can't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('schultask-timing-equaliser', 10);

type UserTokenData = { userId: string };

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly sessions: SessionService,
    private readonly tokens: OneTimeTokenService,
    private readonly passwords: PasswordPolicyService,
    private readonly mail: MailService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async signup(dto: SignupDto) {
    const existing = await this.prisma.user.findFirst({ where: { email: dto.email } });
    if (existing) throw new ConflictException('Email already in use');
    await this.passwords.assertAcceptable(dto.password);

    const adminRole = await this.prisma.role.findFirst({
      where: { orgId: null, name: 'admin' },
    });
    if (!adminRole) {
      throw new InternalServerErrorException(
        'System roles are not seeded — run `pnpm prisma:seed` first',
      );
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);

    const user = await this.prisma.$transaction(async (tx) => {
      const org = await tx.organization.create({ data: { name: dto.orgName } });
      const created = await tx.user.create({
        data: { orgId: org.id, email: dto.email, name: dto.name, passwordHash },
      });
      await tx.userRole.create({ data: { userId: created.id, roleId: adminRole.id } });
      await tx.organization.update({ where: { id: org.id }, data: { ownerId: created.id } });
      return created;
    });

    return this.sessions.issue(user.id, user.orgId);
  }

  async login(dto: LoginDto, ip: string) {
    // One hash per email: field `any` counts failures from every address, field
    // `ip:<addr>` from one. The per-address field locks the guesser, not the
    // account owner. The `any` field only trips for a guesser using many
    // addresses. A single key means one DEL clears both (see resetPassword).
    const failKey = loginFailKey(dto.email);
    const ipField = `ip:${ip}`;
    const [ipFailures, anyFailures] = (await this.redis.hmget(failKey, ipField, 'any')).map((v) => Number(v) || 0);
    if (ipFailures >= MAX_LOGIN_FAILURES || anyFailures >= MAX_LOGIN_FAILURES_ANY_IP) {
      const retryAfterSeconds = Math.max(await this.redis.ttl(failKey), 1);
      throw apiError(
        HttpStatus.TOO_MANY_REQUESTS,
        'locked_out',
        'Too many tries. Please wait 15 minutes.',
        { retryAfterSeconds },
      );
    }

    const user = await this.prisma.user.findFirst({ where: { email: dto.email, deletedAt: null } });
    const valid = await bcrypt.compare(dto.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !valid) {
      // Counted per email string whether or not the account exists, so the
      // lock itself reveals nothing about which emails are registered.
      const results = await this.redis.multi().hincrby(failKey, ipField, 1).hincrby(failKey, 'any', 1).expire(failKey, LOGIN_LOCK_SECONDS, 'NX').exec();
      const count = Number(results?.[0]?.[1]) || 1;
      throw apiError(
        HttpStatus.UNAUTHORIZED,
        'invalid_credentials',
        'Email or password is wrong.',
        { attemptsLeft: Math.max(MAX_LOGIN_FAILURES - count, 0) },
      );
    }

    await this.redis.del(failKey);
    // Said only after the right password, so it reveals nothing to a guesser.
    if (user.deactivatedAt) {
      throw apiError(HttpStatus.FORBIDDEN, 'account_deactivated', 'Your account was switched off. Please ask your administrator.');
    }
    return this.sessions.issue(user.id, user.orgId, dto.keepSignedIn);
  }

  refresh(refreshToken: string) {
    return this.sessions.refresh(refreshToken);
  }

  logout(refreshToken: string) {
    return this.sessions.revoke(refreshToken);
  }

  // Same response whether or not the address has an account. The lookup and
  // send run after the response is built, so latency doesn't differ either.
  async requestMagicLink(email: string) {
    void this.sendLink(email, 'magic-link', MAGIC_LINK_TTL_SECONDS, (url) => ({
      subject: 'Your Schultask sign-in link',
      button: 'Sign in',
      text: `Use this link to sign in. It works for 15 minutes and only once:\n\n${url}\n\nIf you did not ask for it, ignore this email.`,
    }));
    return { sent: true as const, expiresInMinutes: MAGIC_LINK_TTL_SECONDS / 60, resendAfterSeconds: RESEND_AFTER_SECONDS };
  }

  async verifyMagicLink(token: string) {
    const stored = await this.tokens.consume<UserTokenData>('magic-link', token);
    if (!stored) {
      throw apiError(HttpStatus.GONE, 'magic_link_expired', 'This link expired. Request a new one.');
    }
    const user = await this.prisma.user.findFirst({ where: { id: stored.data.userId, deletedAt: null, deactivatedAt: null } });
    if (!user) {
      throw apiError(HttpStatus.GONE, 'magic_link_expired', 'This link expired. Request a new one.');
    }
    return this.sessions.issue(user.id, user.orgId);
  }

  async requestPasswordReset(email: string) {
    void this.sendLink(email, 'password-reset', RESET_TTL_SECONDS, (url) => ({
      subject: 'Reset your Schultask password',
      button: 'Reset password',
      text: `Use this link to choose a new password. It works for 1 hour and only once:\n\n${url}\n\nIf you did not ask for it, ignore this email.`,
    }));
    return { sent: true as const, resendAfterSeconds: RESEND_AFTER_SECONDS };
  }

  async resetTokenStatus(token: string) {
    const stored = await this.tokens.peek<UserTokenData>('password-reset', token);
    if (!stored) throw this.resetGone();
    return { valid: true as const, expiresAt: stored.expiresAt };
  }

  async resetPassword(token: string, password: string) {
    // Check the password first so a rejected one doesn't burn the link.
    if (!(await this.tokens.peek('password-reset', token))) throw this.resetGone();
    await this.passwords.assertAcceptable(password);

    const stored = await this.tokens.consume<UserTokenData>('password-reset', token);
    if (!stored) throw this.resetGone();

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await this.prisma.user
      .update({ where: { id: stored.data.userId, deletedAt: null, deactivatedAt: null }, data: { passwordHash } })
      .catch(() => null);
    if (!user) throw this.resetGone();

    // A reset means the old password may be compromised: end every session,
    // including any attacker's, and clear the failed-login lock.
    await this.sessions.revokeAll(user.id);
    await this.redis.del(loginFailKey(user.email));
    return this.sessions.issue(user.id, user.orgId);
  }

  checkPassword(password: string) {
    return this.passwords.check(password);
  }

  private resetGone() {
    return apiError(HttpStatus.GONE, 'reset_link_expired', 'This link expired. Request a new one.');
  }

  private async sendLink(
    email: string,
    kind: 'magic-link' | 'password-reset',
    ttlSeconds: number,
    compose: (url: string) => { subject: string; text: string; button?: string },
  ) {
    try {
      // At most one email per address and kind per cooldown window; unknown addresses take the slot too, so behaviour matches.
      const fresh = await this.redis.set(`link-cooldown:${kind}:${email.toLowerCase()}`, '1', 'EX', RESEND_AFTER_SECONDS, 'NX');
      if (!fresh) return;
      const user = await this.prisma.user.findFirst({ where: { email, deletedAt: null, deactivatedAt: null } });
      if (!user) return;
      const token = await this.tokens.issue<UserTokenData>(kind, { userId: user.id }, ttlSeconds);
      const origin = this.config.get<string>('FRONTEND_ORIGIN', 'http://localhost:3000');
      const path = kind === 'magic-link' ? `/login/magic/${token}` : `/reset-password/${token}`;
      await this.mail.send({ to: user.email, ...compose(origin + path) });
    } catch (err) {
      this.logger.error(`Could not send ${kind} email: ${(err as Error).message}`);
    }
  }
}
