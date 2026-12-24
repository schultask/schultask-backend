const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { assign, publishedCourse, startApp } = require('./harness');
const { CourseRepeatService } = require('../dist/assignments/course-repeat.service');

const STATEMENT = 'I have read and understood the fire safety rules.';
const later = (months) => new Date(Date.now() + months * 31 * 24 * 60 * 60 * 1000);

describe('repeat training, named results and AI on live courses', () => {
  let h, admin, manager, person;
  before(async () => {
    h = await startApp();
    ({ person } = await h.company());
    admin = await person('admin');
    manager = await person('manager');
  });
  after(() => h.app.close());

  // A learner who finished a course that has an acknowledgement and a quiz.
  async function finished(courseData = {}) {
    const learner = await person('learner', `learner${Math.random().toString(36).slice(2, 8)}`);
    const c = await publishedCourse(h, admin);
    await h.db.course.update({ where: { id: c.course.id }, data: courseData });
    const ack = await h.db.lessonBlock.create({ data: { lessonId: c.read.id, type: 'acknowledgement', sortOrder: 1, contentJson: { text: STATEMENT } } });
    const enrollmentId = await assign(h, admin, c.course.id, learner);
    const lesson = (id) => `/enrollments/${enrollmentId}/lessons/${id}`;
    for (const l of [c.read, c.check]) {
      await h.api('POST', `${lesson(l.id)}/open`, learner);
      if (l === c.read) await h.api('POST', `${lesson(l.id)}/blocks/${ack.id}/acknowledge`, learner);
      else await h.api('POST', `${lesson(l.id)}/blocks/${c.quiz.id}/quiz-submit`, learner, { answers: { q_1: 'b' } });
      assert.equal((await h.api('POST', `${lesson(l.id)}/complete`, learner)).status, 200);
    }
    const enrollment = () => h.db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    return { ...c, learner, ack, enrollmentId, lesson, enrollment };
  }

  const report = async () => {
    const res = await h.api('POST', '/reports/export', admin, { type: 'acknowledgements', period: 'all_time', format: 'csv', pseudonymise: false });
    return (await h.api('GET', new URL(res.data.downloadUrl).pathname)).data;
  };

  it('starts a new run when expired training is assigned again', async () => {
    const f = await finished({ certificateValidMonths: 12 });
    await h.db.certificate.update({ where: { enrollmentId: f.enrollmentId }, data: { validUntil: new Date('2020-01-01') } });
    await assign(h, admin, f.course.id, f.learner);
    const e = await f.enrollment();
    assert.deepEqual([e.status, e.progressPct], ['not_started', 0]);
    assert.equal(await h.db.certificate.count({ where: { userId: f.learner.id } }), 1, 'the earlier certificate stays');
  });

  it('leaves a run alone while its certificate is still valid', async () => {
    const f = await finished({ certificateValidMonths: 12 });
    await assign(h, admin, f.course.id, f.learner);
    assert.equal((await f.enrollment()).status, 'completed');
  });

  it('gives an automatic repeat a due date and keeps the acknowledgement record', async () => {
    const f = await finished({ repeatEveryMonths: 12 });
    await h.app.get(CourseRepeatService).restartDueCourses(later(13));
    assert.equal((await f.enrollment()).status, 'not_started');
    const mine = (await h.api('GET', '/enrollments/me', f.learner)).data.find((e) => e.id === f.enrollmentId);
    assert.ok(mine.dueDate, 'the repeat has a due date');
    const csv = await report();
    assert.match(csv, new RegExp(`${f.learner.email}.*${STATEMENT}`));
  });

  it('keeps a completion when lessons are added later, and counts the course version up', async () => {
    const f = await finished();
    const before = await f.enrollment();
    const added = await h.api('POST', `/modules/${f.read.moduleId}/lessons`, admin, { title: 'New rule', sortOrder: 2 });
    assert.equal(added.status, 201);
    await h.api('POST', `${f.lesson(added.data.id)}/open`, f.learner);
    await h.api('POST', `${f.lesson(added.data.id)}/complete`, f.learner);
    await h.api('POST', `/modules/${f.read.moduleId}/lessons`, admin, { title: 'Another rule', sortOrder: 3 });
    await h.api('POST', `${f.lesson(f.read.id)}/complete`, f.learner);
    const after = await f.enrollment();
    assert.deepEqual([after.status, after.completedAt], ['completed', before.completedAt]);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await h.db.course.findUniqueOrThrow({ where: { id: f.course.id } })).version, f.course.version + 2);
  });

  it('shows managers no single result through the assignment list', async () => {
    const f = await finished();
    const row = async (who) => (await h.api('GET', '/assignments', who)).data.items.find((i) => i.courseId === f.course.id);
    const seen = await row(manager);
    assert.deepEqual([seen.completionPct, seen.overdueCount, seen.status], [undefined, undefined, undefined]);
    assert.equal((await row(admin)).completionPct, 100);
  });

  it('does not let AI rewrite a published course', async () => {
    const c = await publishedCourse(h, admin);
    for (const path of [`/ai/lessons/${c.read.id}/regenerate`, `/ai/blocks/${c.text.id}/regenerate`]) {
      const res = await h.api('POST', path, admin, {});
      assert.deepEqual([res.status, res.data.code], [409, 'course_published'], path);
    }
  });
});
