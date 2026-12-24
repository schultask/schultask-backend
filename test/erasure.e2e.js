const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { assign, publishedCourse, startApp } = require('./harness');
const { MeService } = require('../dist/me/me.service');
const { CompanyDataService } = require('../dist/company/company-data.service');
const { StorageService } = require('../dist/storage/storage.service');

const LONG_AGO = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);

describe('erasure of deleted people', () => {
  let h, me, storage;

  before(async () => {
    h = await startApp();
    me = h.app.get(MeService);
    storage = h.app.get(StorageService);
  });
  after(() => h.app.close());

  const expire = (...people) => h.db.user.updateMany({ where: { id: { in: people.map((p) => p.id) } }, data: { deletedAt: LONG_AGO } });
  const stored = (...people) => h.db.user.count({ where: { id: { in: people.map((p) => p.id) } } });
  const exportFile = async (person) => {
    const key = `exports/${person.id}/data.json`;
    await storage.putObject(key, Buffer.from('{}'), 'application/json');
    return key;
  };
  const exists = async (key) => {
    try {
      Readable.from(await storage.getObjectStream(key)).destroy();
      return true;
    } catch (err) {
      if (err.code === 'NoSuchKey') return false;
      throw err;
    }
  };

  // A manager who is referenced by every foreign key that blocks deleting a user.
  async function authorWithContent() {
    const { org, person } = await h.company();
    const admin = await person('admin');
    await h.db.organization.update({ where: { id: org.id }, data: { ownerId: admin.id } });
    const author = await person('manager', 'author');
    const learner = await person('learner');
    const c = await publishedCourse(h, author);
    const enrollmentId = await assign(h, author, c.course.id, learner);
    const invite = (email, tokenHash, extra) =>
      h.db.invite.create({ data: { orgId: org.id, email, role: 'learner', invitedById: author.id, tokenHash, expiresAt: LONG_AGO, ...extra } });
    await invite(`guest-${org.id}@example.test`, `guest-${org.id}`);
    await h.db.invite.create({
      data: { orgId: org.id, email: author.email, name: 'author', role: 'manager', invitedById: admin.id, tokenHash: `own-${org.id}`, expiresAt: LONG_AGO, acceptedAt: LONG_AGO },
    });
    await h.db.quizAttemptGrant.create({ data: { enrollmentId, blockId: c.quiz.id, extraAttempts: 1, grantedById: author.id } });
    await h.db.learningEvent.create({ data: { orgId: org.id, userId: author.id, verb: 'course_started', objectType: 'course', objectId: c.course.id } });
    return { org, person, admin, author, learner, c, enrollmentId };
  }

  it('erases deleted people of every company when one of them authored content', async () => {
    const a = await authorWithContent();
    const other = await (await h.company()).person('learner');
    const file = await exportFile(a.author);
    const before = await h.db.course.findUniqueOrThrow({ where: { id: a.c.course.id } });
    const elsewhere = await h.company();
    const host = await elsewhere.person('admin');
    const theirs = await h.db.invite.create({
      data: { orgId: elsewhere.org.id, email: a.author.email, role: 'learner', invitedById: host.id, tokenHash: `theirs-${a.org.id}`, expiresAt: LONG_AGO },
    });
    await expire(a.author, other);

    await me.purgeDeleted();
    assert.ok(await h.db.invite.findUnique({ where: { id: theirs.id } }), 'another company keeps its own rows');

    assert.equal(await stored(a.author, other), 0);
    assert.equal(await exists(file), false);
    const course = await h.db.course.findUniqueOrThrow({ where: { id: a.c.course.id } });
    assert.equal(course.createdBy, a.admin.id);
    assert.deepEqual(course.updatedAt, before.updatedAt);
    assert.equal((await h.db.assignment.findFirstOrThrow({ where: { orgId: a.org.id } })).createdBy, a.admin.id);
    const invites = await h.db.invite.findMany({ where: { orgId: a.org.id } });
    assert.deepEqual(invites.map((i) => [i.email, i.invitedById]), [[`guest-${a.org.id}@example.test`, a.admin.id]]);

    // The course still works for the people who had it, and still gives a certificate.
    const lesson = (id) => `/enrollments/${a.enrollmentId}/lessons/${id}`;
    await h.api('POST', `${lesson(a.c.read.id)}/open`, a.learner);
    assert.equal((await h.api('POST', `${lesson(a.c.read.id)}/complete`, a.learner)).status, 200);
    await h.api('POST', `${lesson(a.c.check.id)}/open`, a.learner);
    await h.api('POST', `${lesson(a.c.check.id)}/blocks/${a.c.quiz.id}/quiz-submit`, a.learner, { answers: { q_1: 'b' } });
    assert.equal((await h.api('POST', `${lesson(a.c.check.id)}/complete`, a.learner)).status, 200);
    assert.equal((await h.db.certificate.findUniqueOrThrow({ where: { enrollmentId: a.enrollmentId } })).signerName, 'admin');
  });

  it('leaves what a certificate says about an erased person as it was', async () => {
    const { org, person } = await h.company();
    const learner = await person('learner', 'holder');
    const certificate = await h.db.certificate.create({
      data: {
        id: `SCH-TEST-${org.id}`, orgId: org.id, userId: learner.id, holderName: 'Holder Name', courseId: 'course', courseTitle: 'Fire safety',
        courseVersion: 1, moduleCount: 1, durationMinutes: 1, completedAt: LONG_AGO, signerName: 'Signer', signerTitle: 'Lead',
      },
    });
    await expire(learner);

    await me.purgeDeleted();

    assert.deepEqual(await h.db.certificate.findUniqueOrThrow({ where: { id: certificate.id } }), { ...certificate, userId: null });
  });

  it('erases the person when nobody is left in the company to take over', async () => {
    const { org, person } = await h.company();
    const admin = await person('admin');
    const author = await person('manager', 'author');
    const { course } = await publishedCourse(h, author);
    await expire(admin, author);

    await me.purgeDeleted();

    assert.equal(await stored(admin, author), 0);
    const keeper = await h.db.user.findUniqueOrThrow({ where: { id: (await h.db.course.findUniqueOrThrow({ where: { id: course.id } })).createdBy } });
    assert.deepEqual([keeper.orgId, keeper.name, keeper.passwordHash, keeper.deletedAt], [org.id, 'Former member', '', null]);
  });

  it('keeps going when one person cannot be erased, and erases them on a later night', async (t) => {
    const stuck = await (await h.company()).person('learner', 'stuck');
    const lone = await h.company();
    const fine = await lone.person('learner', 'fine');
    await expire(stuck, fine);
    const deletePrefix = storage.deletePrefix.bind(storage);
    const broken = t.mock.method(storage, 'deletePrefix', async (prefix) => {
      if (prefix.includes(stuck.id)) throw new Error('storage is down');
      return deletePrefix(prefix);
    });

    await me.purgeDeleted();
    assert.deepEqual([await stored(stuck), await stored(fine)], [1, 0]);
    assert.equal(await h.db.user.count({ where: { orgId: lone.org.id } }), 0, 'no stand-in account for someone who owned nothing');

    broken.mock.restore();
    await me.purgeDeleted();
    assert.equal(await stored(stuck), 0);
  });

  it('keeps going when one company cannot be erased', async (t) => {
    const a = await h.company();
    const b = await h.company();
    const stuck = await a.person('admin');
    await b.person('admin');
    for (const { org } of [a, b]) await h.db.organization.update({ where: { id: org.id }, data: { deletionRequestedAt: LONG_AGO } });
    const deletePrefix = storage.deletePrefix.bind(storage);
    const broken = t.mock.method(storage, 'deletePrefix', async (prefix) => {
      if (prefix.includes(stuck.id)) throw new Error('storage is down');
      return deletePrefix(prefix);
    });
    const companies = () => h.db.organization.findMany({ where: { id: { in: [a.org.id, b.org.id] } }, select: { id: true } });

    await h.app.get(CompanyDataService).sweep();
    assert.deepEqual(await companies(), [{ id: a.org.id }]);

    broken.mock.restore();
    await h.app.get(CompanyDataService).sweep();
    assert.deepEqual(await companies(), []);
  });
});
