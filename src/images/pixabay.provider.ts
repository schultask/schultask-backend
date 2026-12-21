import { createHash } from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';

// Searches free pictures and vectors. Pixabay is the first source. Its rules, from its API page: show where the
// pictures come from beside the results, and download a picture you use instead of linking to it. Both are done
// here and in the picker. A third rule is to cache every request for 24 hours, which is done in `call`.
export type PictureKind = 'all' | 'illustration' | 'vector' | 'photo';

export type PictureHit = {
  id: string;
  source: 'pixabay';
  previewUrl: string;
  width: number;
  height: number;
  author: string;
  pageUrl: string;
  tags: string;
  kind: string;
};

export type PictureFile = { buffer: Buffer; mimetype: string; extension: string; hit: PictureHit };

const API = 'https://pixabay.com/api/';
const CACHE_SECONDS = 24 * 60 * 60;

// Pixabay answers 429 once a key passes 100 requests a minute. One key serves every company, so this matters.
export class PictureRateLimitError extends Error {}

// The languages Pixabay can search in. A company's language is used when it is on the list, else English.
const LANGUAGES = new Set(['cs', 'da', 'de', 'en', 'es', 'fr', 'id', 'it', 'hu', 'nl', 'no', 'pl', 'pt', 'ro', 'sk', 'fi', 'sv', 'tr', 'vi', 'th', 'bg', 'ru', 'el', 'ja', 'ko', 'zh']);
export const pixabayLang = (language: string): string => {
  const base = language.toLowerCase().split(/[-_]/)[0];
  return LANGUAGES.has(base) ? base : 'en';
};
export const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

type RawHit = { id: number; pageURL: string; type: string; tags: string; previewURL: string; largeImageURL: string; imageWidth: number; imageHeight: number; user: string };

// Pictures only come from Pixabay's own hosts, over https.
export const isPixabayUrl = (url: string): boolean => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname === 'pixabay.com' || u.hostname.endsWith('.pixabay.com'));
  } catch {
    return false;
  }
};

const toHit = (r: RawHit): PictureHit => ({
  id: String(r.id),
  source: 'pixabay',
  previewUrl: r.previewURL,
  width: r.imageWidth,
  height: r.imageHeight,
  author: r.user,
  pageUrl: r.pageURL,
  tags: r.tags,
  kind: r.type,
});

@Injectable()
export class PixabayProvider {
  private readonly log = new Logger(PixabayProvider.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  get available(): boolean {
    return Boolean(this.config.get<string>('PIXABAY_API_KEY'));
  }

  // Results are public, so one cached answer serves every company that asks the same thing. That also keeps
  // the shared key under Pixabay's limit. A cache that is down never blocks a search.
  private async call(params: Record<string, string>): Promise<RawHit[]> {
    const cacheKey = `pixabay:${createHash('sha1').update(JSON.stringify(Object.entries(params).sort())).digest('hex')}`;
    try {
      const cached = await this.redis.get(cacheKey);
      if (cached) return JSON.parse(cached) as RawHit[];
    } catch (error) {
      this.log.warn(`Picture cache read failed: ${(error as Error).message}`);
    }
    const url = new URL(API);
    url.search = new URLSearchParams({ key: this.config.getOrThrow<string>('PIXABAY_API_KEY'), safesearch: 'true', ...params }).toString();
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (res.status === 429) throw new PictureRateLimitError('Picture search is over its limit');
    if (!res.ok) throw new Error(`Picture search answered ${res.status}`);
    const body = (await res.json()) as { hits?: RawHit[] };
    const hits = Array.isArray(body.hits) ? body.hits : [];
    try {
      await this.redis.set(cacheKey, JSON.stringify(hits), 'EX', CACHE_SECONDS);
    } catch (error) {
      this.log.warn(`Picture cache write failed: ${(error as Error).message}`);
    }
    return hits;
  }

  async search(query: string, kind: PictureKind, wide: boolean, language = 'en'): Promise<PictureHit[]> {
    const hits = await this.call({ q: query.slice(0, 100), lang: pixabayLang(language), image_type: kind, orientation: wide ? 'horizontal' : 'all', per_page: '18' });
    return hits.map(toHit);
  }

  // The picture is looked up again by id on the server, so the caller never hands over a link to fetch.
  async download(id: string): Promise<PictureFile> {
    const [raw] = await this.call({ id });
    if (!raw || !isPixabayUrl(raw.largeImageURL)) throw new Error('That picture is not available');
    const res = await fetch(raw.largeImageURL, { signal: AbortSignal.timeout(20_000), redirect: 'error' });
    if (!res.ok) throw new Error(`Picture download answered ${res.status}`);
    const mimetype = (res.headers.get('content-type') ?? '').split(';')[0].trim();
    const extension = TYPES[mimetype];
    if (!extension) throw new Error('That picture is not a supported type');
    if (Number(res.headers.get('content-length') ?? 0) > MAX_PICTURE_BYTES) throw new Error('That picture is too large');
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > MAX_PICTURE_BYTES) throw new Error('That picture is too large');
    return { buffer, mimetype, extension, hit: toHit(raw) };
  }
}
