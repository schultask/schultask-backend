import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { MAX_PICTURE_BYTES, PictureRateLimitError, PixabayProvider, isPixabayUrl, pixabayLang } from './pixabay.provider';

const raw = (patch: Record<string, unknown> = {}) => ({ id: 7, pageURL: 'https://pixabay.com/en/x-7/', type: 'vector', tags: 'shield, security', previewURL: 'https://cdn.pixabay.com/p.jpg', largeImageURL: 'https://pixabay.com/get/abc_1280.jpg', imageWidth: 1280, imageHeight: 720, user: 'Maker', ...patch });
const fakeRedis = (broken = false) => {
  const store = new Map<string, string>();
  const fail = () => Promise.reject(new Error('redis down'));
  return { store, get: jest.fn((k: string) => (broken ? fail() : Promise.resolve(store.get(k) ?? null))), set: jest.fn((k: string, v: string) => (broken ? fail() : (store.set(k, v), Promise.resolve('OK')))) };
};
const provider = (key = 'k', redis: ReturnType<typeof fakeRedis> = fakeRedis()) => new PixabayProvider({ get: () => key, getOrThrow: () => key } as unknown as ConfigService, redis as unknown as Redis);
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const image = (type: string, bytes = 10, extra: Record<string, string> = {}) => new Response(Buffer.alloc(bytes), { status: 200, headers: { 'content-type': type, ...extra } });

afterEach(() => jest.restoreAllMocks());

describe('isPixabayUrl', () => {
  it('accepts only https links on pixabay hosts', () => {
    expect(isPixabayUrl('https://pixabay.com/get/a.jpg')).toBe(true);
    expect(isPixabayUrl('https://cdn.pixabay.com/a.jpg')).toBe(true);
    expect(isPixabayUrl('http://pixabay.com/a.jpg')).toBe(false);
    expect(isPixabayUrl('https://evilpixabay.com/a.jpg')).toBe(false);
    expect(isPixabayUrl('https://pixabay.com.evil.test/a.jpg')).toBe(false);
    expect(isPixabayUrl('not a url')).toBe(false);
  });
});

describe('PixabayProvider', () => {
  it('is available only when the server has a key', () => {
    expect(provider('k').available).toBe(true);
    expect(provider('').available).toBe(false);
  });

  it('searches safe results and returns the fields the picker shows', async () => {
    const spy = jest.spyOn(global, 'fetch').mockResolvedValue(json({ hits: [raw()] }));
    const [hit] = await provider().search('security', 'vector', true);
    expect(hit).toMatchObject({ id: '7', author: 'Maker', tags: 'shield, security', source: 'pixabay' });
    const called = new URL(String(spy.mock.calls[0][0]));
    expect(called.searchParams.get('safesearch')).toBe('true');
    expect(called.searchParams.get('image_type')).toBe('vector');
    expect(called.searchParams.get('orientation')).toBe('horizontal');
  });

  it('downloads a picture by id and returns its bytes and type', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(json({ hits: [raw()] })).mockResolvedValueOnce(image('image/png', 20));
    const file = await provider().download('7');
    expect(file).toMatchObject({ mimetype: 'image/png', extension: 'png' });
    expect(file.buffer.length).toBe(20);
  });

  it('refuses a download link that is not on a pixabay host', async () => {
    const spy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(json({ hits: [raw({ largeImageURL: 'https://evil.test/a.png' })] }));
    await expect(provider().download('7')).rejects.toThrow('not available');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('refuses a file that is not a picture type, or is too large', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(json({ hits: [raw()] })).mockResolvedValueOnce(image('text/html'));
    await expect(provider().download('7')).rejects.toThrow('supported type');
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(json({ hits: [raw()] })).mockResolvedValueOnce(image('image/png', 10, { 'content-length': String(MAX_PICTURE_BYTES + 1) }));
    await expect(provider().download('7')).rejects.toThrow('too large');
  });
});

describe('PixabayProvider cache, language and limit', () => {
  it('answers a repeated search from the cache for 24 hours', async () => {
    const redis = fakeRedis();
    const spy = jest.spyOn(global, 'fetch').mockResolvedValue(json({ hits: [raw()] }));
    const p = provider('k', redis);
    await p.search('security', 'all', false, 'de');
    await p.search('security', 'all', false, 'de');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(redis.set.mock.calls[0].slice(2)).toEqual(['EX', 86400]);
  });

  it('does not share a cached answer between two languages', async () => {
    const spy = jest.spyOn(global, 'fetch').mockImplementation(() => Promise.resolve(json({ hits: [raw()] })));
    const p = provider();
    await p.search('security', 'all', false, 'de');
    await p.search('security', 'all', false, 'en');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('keeps searching when the cache is down', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(json({ hits: [raw()] }));
    expect(await provider('k', fakeRedis(true)).search('security', 'all', false)).toHaveLength(1);
  });

  it('turns a 429 into a rate limit error and caches nothing', async () => {
    const redis = fakeRedis();
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response('API rate limit exceeded', { status: 429 }));
    await expect(provider('k', redis).search('x', 'all', false)).rejects.toBeInstanceOf(PictureRateLimitError);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('searches in the company language when Pixabay supports it, else English', async () => {
    const spy = jest.spyOn(global, 'fetch').mockResolvedValue(json({ hits: [] }));
    await provider().search('Sicherheit', 'all', false, 'de-DE');
    expect(new URL(String(spy.mock.calls[0][0])).searchParams.get('lang')).toBe('de');
    expect(pixabayLang('de')).toBe('de');
    expect(pixabayLang('tlh')).toBe('en');
  });
});
