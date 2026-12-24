const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { assign, publishedCourse, startApp } = require('./harness');

describe('a learner cannot get proof without learning', () => {
  let h, admin, manager, learner, c, enrollmentId;

  before(async () => {
    h = await startApp();
    const { person } = await h.company();
    admin = await person('admin');
    manager = await person('manager');
    learner = await person('learner');
    c = await publishedCourse(h, admin);
    enrollmentId = await assign(h, admin, c.course.id, learner);
  });
  after(() => h.app.close());

  it('keeps every authoring route from learners', async () => {
    const lessonPath = `/modules/${c.read.moduleId}/lessons/${c.check.id}/blocks/${c.quiz.id}/content`;
    const routes = ['/courses', `/courses/${c.course.id}`, `/courses/${c.course.id}/export/scorm12`, `/courses/${c.course.id}/thumbnail`, lessonPath, `/courses/${c.course.id}/enrollments`];
    for (const path of routes) {
      assert.equal((await h.api('GET', path, learner)).status, 403, path);
    }
  });

  it('still lets authors read their courses', async () => {
    assert.equal((await h.api('GET', `/courses/${c.course.id}`, manager)).status, 200);
    assert.equal((await h.api('GET', '/courses', admin)).data.length, 1);
  });

  const lesson = (id) => `/enrollments/${enrollmentId}/lessons/${id}`;

  it('refuses to complete a lesson that was never opened', async () => {
    const res = await h.api('POST', `${lesson(c.read.id)}/complete`, learner);
    assert.deepEqual([res.status, res.data.code], [409, 'lesson_not_opened']);
  });

  it('does not show the answers while attempts remain', async () => {
    const res = await h.api('POST', `${lesson(c.check.id)}/blocks/${c.quiz.id}/quiz-submit`, learner, { answers: {} });
    assert.equal(res.data.passed, false);
    assert.deepEqual(res.data.toReview, [{ questionId: 'q_1', prompt: 'Pick b', yourAnswerText: [], correctAnswerText: [], explanation: '' }]);
  });

  it('reports only time that was really spent', async () => {
    for (const l of [c.read, c.check]) {
      await h.api('POST', `${lesson(l.id)}/open`, learner);
      if (l === c.check) await h.api('POST', `${lesson(l.id)}/blocks/${c.quiz.id}/quiz-submit`, learner, { answers: { q_1: 'b' } });
      assert.equal((await h.api('POST', `${lesson(l.id)}/complete`, learner)).status, 200);
    }
    const done = await h.api('GET', `/enrollments/${enrollmentId}/complete`, learner);
    assert.equal(done.data.timeSpentMinutes, 0);
  });
});
