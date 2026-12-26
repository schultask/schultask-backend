const { describe, it, before, after, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPPORT_EMAIL = 'support@schultask.de';
const { startApp } = require('./harness');
const { MailService } = require('../dist/mail/mail.service');
const { REDIS_CLIENT } = require('../dist/redis/redis.module');

const request = (patch = {}) => ({ name: 'Anna Beispiel', email: 'Anna@Example.com', company: 'Beispiel GmbH', teamSize: '50-250', message: 'We need GDPR training.\nhttps://evil.example/phish', locale: 'de', ...patch });

describe('the public contact form', () => {
  let h, send;
  before(async () => {
    h = await startApp();
    send = mock.method(h.app.get(MailService), 'send', async () => {});
  });
  after(async () => {
    mock.restoreAll();
    await h.app.close();
  });
  beforeEach(async () => {
    send.mock.resetCalls();
    const redis = h.app.get(REDIS_CLIENT);
    for (const key of [...(await redis.keys('rate:*')), ...(await redis.keys('contact-confirm:*'))]) await redis.del(key);
  });

  const submit = (patch) => h.api('POST', '/contact', undefined, request(patch));
  const sent = () => send.mock.calls.map((call) => call.arguments[0]);

  it('mails support with the message quoted and confirms to the visitor once per address', async () => {
    assert.equal((await submit({ company: 'Evil\r\nBcc: x@y.z' })).status, 204);
    const [toSupport, confirmation] = sent();
    assert.deepEqual([toSupport.to, toSupport.replyTo, toSupport.subject], ['support@schultask.de', 'anna@example.com', 'Demo request: Evil Bcc: x@y.z']);
    assert.ok(toSupport.text.includes('> https://evil.example/phish'), toSupport.text);
    assert.doesNotMatch(toSupport.text, /^https?:\/\//m);
    assert.deepEqual([confirmation.to, confirmation.subject], ['anna@example.com', 'Wir haben Ihre Anfrage erhalten']);
    await submit();
    assert.equal(sent().length, 3);
  });

  it('ignores a honeypot submission', async () => {
    assert.equal((await submit({ website: 'http://spam.example' })).status, 204);
    assert.equal(sent().length, 0);
  });

  it('refuses when no support address is set, so no lead is lost silently', async () => {
    delete process.env.SUPPORT_EMAIL;
    const res = await submit();
    process.env.SUPPORT_EMAIL = 'support@schultask.de';
    assert.deepEqual([res.status, res.data.code], [503, 'contact_unavailable']);
    assert.equal(sent().length, 0);
  });
});
