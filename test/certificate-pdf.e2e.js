const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { assign, publishedCourse, startApp } = require('./harness');

const HOLDERS = ['Ayşe Yıldırım', 'Łukasz Wiśniewski'];
const COMPANY = 'Żółć & Yıldız GmbH';

describe('PDFs keep non-German names and speak the company language', () => {
  let h, admin, learner;
  let seq = 0;

  before(async () => {
    h = await startApp();
    const { org, person } = await h.company();
    admin = await person('admin');
    learner = await person('learner');
    await h.db.organization.update({ where: { id: org.id }, data: { name: COMPANY, ownerId: admin.id } });
  });
  after(() => h.app.close());

  const setLanguage = (defaultLanguage) => h.db.organization.update({ where: { id: admin.orgId }, data: { defaultLanguage } });

  async function pdfText(path, who) {
    const res = await fetch((await h.app.getUrl()) + path, { headers: { authorization: `Bearer ${who.token}` } });
    assert.equal(res.status, 200, path);
    const { extractText, getDocumentProxy } = await import('unpdf');
    const { text, totalPages } = await extractText(await getDocumentProxy(new Uint8Array(await res.arrayBuffer())), { mergePages: true });
    assert.equal(totalPages, 1);
    return text;
  }

  async function certificate(holderName) {
    const id = `SCH-2026-${String(Date.now() % 100000).padStart(5, '0')}${++seq}`;
    await h.db.certificate.create({
      data: {
        id, orgId: admin.orgId, userId: learner.id, holderName, courseId: 'c', courseTitle: 'Ochrona przed pożarem', courseVersion: 1,
        moduleCount: 1, durationMinutes: 19, quizScorePct: 100, completedAt: new Date('2026-12-24'), validUntil: new Date('2027-12-24'),
        signerName: 'Gülşen Çelik', signerTitle: 'Ausbildungsleiterin',
      },
    });
    return pdfText(`/certificates/${id}/pdf`, learner);
  }

  const assertHas = (text, parts) => {
    for (const part of parts) assert.ok(text.includes(part), `"${part}" not in: ${text}`);
  };

  it('writes the names as they are', async () => {
    await setLanguage('en');
    for (const name of HOLDERS) {
      assertHas(await certificate(name), [name, COMPANY.toLocaleUpperCase('en'), 'Ochrona przed pożarem', 'Gülşen Çelik']);
    }
  });

  it('writes an English certificate for an English company', async () => {
    await setLanguage('en');
    assertHas(await certificate(HOLDERS[0]), ['Certificate of completion', 'Completed 2026-12-24', 'Valid until 2027-12-24']);
  });

  it('writes a German certificate for a German company', async () => {
    await setLanguage('de');
    const text = await certificate(HOLDERS[0]);
    assertHas(text, ['Teilnahmebescheinigung', 'Abgeschlossen am 24.12.2026', 'Abschlussquiz 100 %', 'Gültig bis 24.12.2027', 'Prüfen unter']);
    assert.ok(!/Certificate|certifies|Completed|Valid until/.test(text), text);
  });

  it('gives a German company a German signer title when none is set', async () => {
    await setLanguage('de');
    const c = await publishedCourse(h, admin);
    const enrollmentId = await assign(h, admin, c.course.id, learner);
    const lesson = (id) => `/enrollments/${enrollmentId}/lessons/${id}`;
    for (const l of [c.read, c.check]) {
      await h.api('POST', `${lesson(l.id)}/open`, learner);
      if (l === c.check) await h.api('POST', `${lesson(l.id)}/blocks/${c.quiz.id}/quiz-submit`, learner, { answers: { q_1: 'b' } });
      await h.api('POST', `${lesson(l.id)}/complete`, learner);
    }
    const done = await h.api('GET', `/enrollments/${enrollmentId}/complete`, learner);
    assert.equal(done.data.certificate.issuedBy.signerTitle, 'Kursverantwortung');
  });

  it('writes the company name on the invoice as it is', async () => {
    const id = `SCH-INV-${Date.now()}`;
    await h.db.invoice.create({ data: { id, orgId: admin.orgId, issuedOn: new Date('2026-12-01'), dueOn: new Date('2026-12-15'), amountCents: 12345 } });
    assertHas(await pdfText(`/invoices/${id}/pdf`, admin), [COMPANY, 'EUR 123.45']);
  });
});
