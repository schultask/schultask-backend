const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

// A server with no AI provider set up.
for (const name of ['AI_API_KEY', 'OPENAI_API_KEY', 'AI_BASE_URL', 'AI_STUB', 'CLOUDFLARE_TUNNEL']) delete process.env[name];
const { publishedCourse, startApp } = require('./harness');

describe('a server without an AI provider', () => {
  let h, admin, c;

  before(async () => {
    h = await startApp();
    admin = await (await h.company()).person('admin');
    c = await publishedCourse(h, admin);
    // The AI author works on drafts only.
    await h.db.course.update({ where: { id: c.course.id }, data: { status: 'draft' } });
  });
  after(() => h.app.close());

  const used = () => h.db.aiUsage.count({ where: { orgId: admin.orgId } });

  it('refuses AI requests without using up the monthly allowance', async () => {
    const requests = [
      ['/ai/chat', { messages: [{ role: 'user', content: 'Hello' }] }],
      ['/ai/generate-outline', { courseId: c.course.id }],
      ['/courses/ai-draft', { brief: 'Fire safety for everyone who works in the warehouse', language: 'en', moduleCount: 1, tone: 'neutral', attachmentIds: [] }],
      [`/ai/lessons/${c.read.id}/suggest`, { action: 'shorten' }],
    ];
    await h.db.lessonBlock.update({ where: { id: c.text.id }, data: { contentJson: { body: '<p>Leave the building.</p>' } } });
    for (const [path, body] of requests) {
      const res = await h.api('POST', path, admin, body);
      assert.deepEqual([res.status, res.data.code], [503, 'ai_not_configured'], path);
    }
    assert.equal(await used(), 0);
    assert.equal(await h.db.course.count({ where: { orgId: admin.orgId } }), 1);
  });

  it('counts a request once a provider is set up', async () => {
    process.env.AI_STUB = '1';
    const res = await h.api('POST', '/ai/generate-outline', admin, { courseId: c.course.id });
    delete process.env.AI_STUB;
    assert.equal(res.status, 201);
    assert.equal(await used(), 1);
  });
});

describe('the public list of subprocessors', () => {
  let h;
  before(async () => (h = await startApp()));
  after(() => h.app.close());

  const names = async () => (await h.api('GET', '/subprocessors')).data.hosting.processors.map((p) => p.name);

  it('names Cloudflare only when traffic goes through its tunnel', async () => {
    assert.ok(!(await names()).includes('Cloudflare'));
    process.env.CLOUDFLARE_TUNNEL = '1';
    assert.ok((await names()).includes('Cloudflare'));
    delete process.env.CLOUDFLARE_TUNNEL;
  });
});
