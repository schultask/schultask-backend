import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

// Searches free pictures and vectors. Pixabay is the first source. Its rules, from its API page: show where the
// pictures come from beside the results, and download a picture you use instead of linking to it. Both are done
// here and in the picker.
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
  constructor(private readonly config: ConfigService) {}

  get available(): boolean {
    return Boolean(this.config.get<string>('PIXABAY_API_KEY'));
  }

  private async call(params: Record<string, string>): Promise<RawHit[]> {
    const url = new URL(API);
    url.search = new URLSearchParams({ key: this.config.getOrThrow<string>('PIXABAY_API_KEY'), safesearch: 'true', ...params }).toString();
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Picture search answered ${res.status}`);
    const body = (await res.json()) as { hits?: RawHit[] };
    return Array.isArray(body.hits) ? body.hits : [];
  }

  async search(query: string, kind: PictureKind, wide: boolean): Promise<PictureHit[]> {
    const hits = await this.call({ q: query.slice(0, 100), image_type: kind, orientation: wide ? 'horizontal' : 'all', per_page: '18' });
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
