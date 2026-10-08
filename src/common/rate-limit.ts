import { HttpStatus } from '@nestjs/common';
import type Redis from 'ioredis';
import { apiError } from './api-error';

// Fixed-window counter in Redis. Throws 429 `rate_limited` once `limit`
// requests were seen for `key` within `windowSeconds`.
export async function rateLimit(redis: Redis, key: string, limit: number, windowSeconds: number) {
  const redisKey = `rate:${key}`;
  const count = await redis.incr(redisKey);
  if (count === 1) await redis.expire(redisKey, windowSeconds);
  if (count > limit) {
    const retryAfterSeconds = Math.max(await redis.ttl(redisKey), 1);
    throw apiError(HttpStatus.TOO_MANY_REQUESTS, 'rate_limited', 'Too many requests. Try again later.', { retryAfterSeconds });
  }
}
