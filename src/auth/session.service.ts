import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomBytes } from 'crypto';
import type Redis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.module';

const LONG_TTL_SECONDS = 60 * 60 * 24 * 30; // "keep me signed in"
const SHORT_TTL_SECONDS = 60 * 60 * 24;
const REFRESH_KEY_PREFIX = 'refresh:';
// Per-user index of live refresh tokens, so a password reset can revoke every
// session of that user (the token key alone can't be searched by user).
const USER_SESSIONS_PREFIX = 'user-refresh:';
// Per-user session epoch. Every refresh token records the epoch it was issued
// under, and revokeAll bumps it, so a token issued or rotated concurrently with
// a revoke is dead on arrival even though it was written after the bump. Never
// expires: a missing key is epoch 0, and expiry would orphan live tokens.
const USER_EPOCH_PREFIX = 'user-epoch:';

type RefreshRecord = { userId: string; keep: boolean; epoch: number };

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  private async currentEpoch(userId: string) {
    return Number(await this.redis.get(USER_EPOCH_PREFIX + userId)) || 0;
  }

  // `epoch` is passed only by refresh, which must carry the consumed token's
  // epoch forward: reading the current one here would let a rotation that raced
  // a revokeAll mint a token under the new epoch.
  async issue(userId: string, orgId: string, keep = true, epoch?: number) {
    const accessToken = this.jwt.sign(
      { sub: userId, orgId },
      { expiresIn: '15m', secret: this.config.getOrThrow('JWT_SECRET') },
    );

    const refreshToken = randomBytes(32).toString('hex');
    const ttl = keep ? LONG_TTL_SECONDS : SHORT_TTL_SECONDS;
    const record: RefreshRecord = { userId, keep, epoch: epoch ?? (await this.currentEpoch(userId)) };
    await this.redis
      .multi()
      .set(REFRESH_KEY_PREFIX + refreshToken, JSON.stringify(record), 'EX', ttl)
      .sadd(USER_SESSIONS_PREFIX + userId, refreshToken)
      .expire(USER_SESSIONS_PREFIX + userId, LONG_TTL_SECONDS)
      .exec();

    return { accessToken, refreshToken };
  }

  // Rotating: the presented token is consumed atomically (GETDEL), so a
  // replayed token fails even under concurrent requests.
  async refresh(refreshToken: string) {
    const raw = await this.redis.getdel(REFRESH_KEY_PREFIX + refreshToken);
    const record = raw ? this.parse(raw) : null;
    if (!record) throw new UnauthorizedException('Invalid or expired refresh token');

    await this.redis.srem(USER_SESSIONS_PREFIX + record.userId, refreshToken);
    if (record.epoch !== (await this.currentEpoch(record.userId))) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    const user = await this.prisma.user.findFirst({ where: { id: record.userId, deletedAt: null, deactivatedAt: null } });
    if (!user) throw new UnauthorizedException('Invalid or expired refresh token');
    return this.issue(user.id, user.orgId, record.keep, record.epoch);
  }

  async revoke(refreshToken: string) {
    const raw = await this.redis.getdel(REFRESH_KEY_PREFIX + refreshToken);
    const record = raw ? this.parse(raw) : null;
    if (record) await this.redis.srem(USER_SESSIONS_PREFIX + record.userId, refreshToken);
  }

  async revokeAll(userId: string) {
    // Bump first: from here on no token issued before this call is usable, even
    // one a concurrent refresh is still writing. The deletes below are cleanup.
    await this.redis.incr(USER_EPOCH_PREFIX + userId);
    const tokens = await this.redis.smembers(USER_SESSIONS_PREFIX + userId);
    const pipeline = this.redis.multi();
    for (const token of tokens) pipeline.del(REFRESH_KEY_PREFIX + token);
    pipeline.del(USER_SESSIONS_PREFIX + userId);
    await pipeline.exec();
  }

  private parse(raw: string): RefreshRecord | null {
    try {
      const value = JSON.parse(raw) as Partial<RefreshRecord>;
      return typeof value.userId === 'string'
        ? { userId: value.userId, keep: value.keep !== false, epoch: typeof value.epoch === 'number' ? value.epoch : 0 }
        : null;
    } catch {
      return null;
    }
  }
}
