import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';

export type OneTimeTokenKind = 'magic-link' | 'password-reset';
type Stored<T> = { data: T; expiresAt: string };

// Emailed, single-use tokens. Only the SHA-256 of a token is stored, so a
// Redis dump holds nothing that can be replayed as a link.
@Injectable()
export class OneTimeTokenService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async issue<T>(kind: OneTimeTokenKind, data: T, ttlSeconds: number) {
    const token = randomBytes(32).toString('base64url');
    const stored: Stored<T> = {
      data,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    };
    await this.redis.set(this.key(kind, token), JSON.stringify(stored), 'EX', ttlSeconds);
    return token;
  }

  async peek<T>(kind: OneTimeTokenKind, token: string) {
    return this.parse<T>(await this.redis.get(this.key(kind, token)));
  }

  // Atomic read-and-delete: two concurrent uses of one link can't both win.
  async consume<T>(kind: OneTimeTokenKind, token: string) {
    return this.parse<T>(await this.redis.getdel(this.key(kind, token)));
  }

  private parse<T>(raw: string | null) {
    return raw ? (JSON.parse(raw) as Stored<T>) : null;
  }

  private key(kind: OneTimeTokenKind, token: string) {
    return `ott:${kind}:${createHash('sha256').update(token).digest('hex')}`;
  }
}
