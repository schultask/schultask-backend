const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./harness');

describe('a new company can use the German catalog at once', () => {
  let h, admin;

  before(async () => {
    h = await startApp();
    const { person } = await h.company();
    admin = await person('admin');
  });
  after(() => h.app.close());

  it('starts in German', async () => {
    assert.equal((await h.api('GET', '/company', admin)).data.defaultLanguage, 'de');
  });

  it('adds a catalog course without changing a setting', async () => {
    const [course] = (await h.api('GET', '/catalog', admin)).data.items;
    const res = await h.api('POST', '/licenses', admin, { courseId: course.id });
    assert.equal(res.status, 201, JSON.stringify(res.data));
  });
});
