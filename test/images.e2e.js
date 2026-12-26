const { describe, it, before, after, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');

process.env.PIXABAY_API_KEY = 'k';
const { publishedCourse, startApp } = require('./harness');
const { REDIS_CLIENT } = require('../dist/redis/redis.module');
const { StorageService } = require('../dist/storage/storage.service');
const { MAX_PICTURE_BYTES } = require('../dist/images/pixabay.provider');

const raw = (patch = {}) => ({ id: 7, pageURL: 'https://pixabay.com/en/x-7/', type: 'vector', tags: 'shield, security', previewURL: 'https://cdn.pixabay.com/p.jpg', largeImageURL: 'https://pixabay.com/get/abc.png', imageWidth: 1280, imageHeight: 720, user: 'Maker', ...patch });
const found = (hit) => new Response(JSON.stringify({ hits: [hit] }));
const picture = (type = 'image/png', headers = {}) => new Response('picture', { headers: { 'content-type': type, ...headers } });

describe('picture search', () => {
  let h, redis, admin, c, calls, answer;

  // Pixabay is the only thing replaced. Everything else, the app's own requests included, is real.
  before(async () => {
    const realFetch = global.fetch;
    mock.method(global, 'fetch', (url, init) => {
      if (!new URL(String(url)).hostname.endsWith('pixabay.com')) return realFetch(url, init);
      calls.push(new URL(String(url)));
      return Promise.resolve(answer(new URL(String(url))));
    });
    h = await startApp();
    redis = h.app.get(REDIS_CLIENT);
    admin = await company('de');
    c = await publishedCourse(h, admin);
  });
  after(async () => {
    mock.restoreAll();
    await h.app.close();
  });
  beforeEach(async () => {
    calls = [];
    answer = () => found(raw());
    for (const key of await redis.keys('pixabay*')) await redis.del(key);
  });

  async function company(defaultLanguage, imageSearchEnabled = true) {
    const { org, person } = await h.company();
    await h.db.organization.update({ where: { id: org.id }, data: { defaultLanguage, imageSearchEnabled } });
    return person('admin');
  }
  const search = (who, q = 'security') => h.api('GET', `/images/search?q=${q}&kind=vector&wide=1`, who);
  const enabled = async (who) => (await h.api('GET', '/images/status', who)).data.enabled;
  const imageBlock = (contentJson) => h.db.lessonBlock.create({ data: { lessonId: c.read.id, type: 'image', sortOrder: 5, contentJson } });
  const pick = (blockId, id = '7') => h.api('POST', '/images/pick', admin, { id, moduleId: c.read.moduleId, lessonId: c.read.id, blockId });

  it('is on only with both the company switch and the server key, and calls nobody while off', async () => {
    const off = await company('de', false);
    assert.equal(await enabled(off), false);
    assert.equal((await search(off)).status, 403);
    assert.equal((await h.api('POST', '/images/pick', off, { id: '7', moduleId: c.read.moduleId, lessonId: c.read.id, blockId: c.text.id })).status, 403);
    assert.equal(calls.length, 0);
    assert.equal(await enabled(admin), true);
    delete process.env.PIXABAY_API_KEY;
    assert.equal(await enabled(admin), false);
    process.env.PIXABAY_API_KEY = 'k';
  });

  it('searches safely in the company language and caches each language for 24 hours', async () => {
    const res = await search(admin);
    assert.deepEqual([res.data[0].id, res.data[0].author, res.data[0].source], ['7', 'Maker', 'pixabay']);
    assert.deepEqual(['safesearch', 'image_type', 'orientation', 'lang'].map((k) => calls[0].searchParams.get(k)), ['true', 'vector', 'horizontal', 'de']);
    await search(admin);
    assert.equal(calls.length, 1);
    const [key] = await redis.keys('pixabay:*');
    assert.ok((await redis.ttl(key)) > 86_000);
    await search(await company('en'));
    assert.equal(calls.length, 2);
  });

  it('copies a picked picture to our storage with its credit, keeping an alt text the author wrote', async () => {
    answer = (url) => (url.pathname.startsWith('/get/') ? picture() : found(raw()));
    const own = await imageBlock({ alt: 'A shield' });
    const res = await pick(own.id);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual([res.data.contentJson.alt, res.data.contentJson.credit], ['A shield', { source: 'Pixabay', author: 'Maker', url: 'https://pixabay.com/en/x-7/' }]);
    let body = '';
    for await (const chunk of await h.app.get(StorageService).getObjectStream(res.data.contentKey)) body += chunk;
    assert.equal(body, 'picture');
    assert.equal((await pick((await imageBlock({})).id)).data.contentJson.alt, 'shield, security');
  });

  it('refuses a download from another host, of another type, or too large', async () => {
    const { id } = await imageBlock({});
    const cases = [
      ['1', raw({ largeImageURL: 'https://evil.test/a.png' }), picture()],
      ['2', raw(), picture('text/html')],
      ['3', raw(), picture('image/png', { 'content-length': String(MAX_PICTURE_BYTES + 1) })],
    ];
    for (const [pictureId, hit, file] of cases) {
      answer = (url) => (url.pathname.startsWith('/get/') ? file : found(hit));
      const res = await pick(id, pictureId);
      assert.deepEqual([res.status, res.data.code], [502, 'pictures_unavailable'], pictureId);
    }
  });

  it('tells the author to wait when Pixabay is over its limit, and caches nothing', async () => {
    answer = () => new Response('API rate limit exceeded', { status: 429 });
    const res = await search(admin);
    assert.deepEqual([res.status, res.data.code], [429, 'pictures_rate_limited']);
    assert.deepEqual(await redis.keys('pixabay:*'), []);
  });

  it('stops one company from using up the shared key', async (t) => {
    const now = Date.now();
    t.mock.method(Date, 'now', () => now); // the limit counts per minute
    for (let i = 0; i < 30; i++) assert.equal((await search(admin)).status, 200);
    assert.equal((await search(admin)).status, 429);
    assert.equal((await search(await company('de'))).status, 200);
  });

  it('keeps searching when the cache is down', async (t) => {
    for (const name of ['get', 'set']) {
      const real = redis[name].bind(redis);
      t.mock.method(redis, name, (key, ...rest) => (String(key).startsWith('pixabay:') ? Promise.reject(new Error('redis down')) : real(key, ...rest)));
    }
    assert.equal((await search(admin)).data.length, 1);
  });
});
