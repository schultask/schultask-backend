const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { assign, publishedCourse, startApp, QUIZ } = require('./harness');

describe('default quizzes and small courses give nothing away', () => {
  let h, admin, manager, learner, c, enrollmentId;
  before(async () => {
    h = await startApp();
    const { person } = await h.company();
    admin = await person('admin');
    manager = await person('manager');
    learner = await person('learner');
    c = await publishedCourse(h, admin);
    // The default quiz has a pass mark and no attempt limit.
    const { maxAttempts: _, ...unlimited } = QUIZ;
    await h.db.lessonBlock.update({ where: { id: c.quiz.id }, data: { contentJson: unlimited } });
    enrollmentId = await assign(h, admin, c.course.id, learner);
    // A finished learner who confirmed a statement, so every report has a row that could leak.
    const ack = await h.db.lessonBlock.create({ data: { lessonId: c.read.id, type: 'acknowledgement', sortOrder: 1, contentJson: { text: 'I have read the rules.' } } });
    const lesson = (id) => `/enrollments/${enrollmentId}/lessons/${id}`;
    await h.api('POST', `${lesson(c.read.id)}/open`, learner);
    assert.equal((await h.api('POST', `${lesson(c.read.id)}/blocks/${ack.id}/acknowledge`, learner)).status, 204);
    await h.api('POST', `${lesson(c.read.id)}/complete`, learner);
  });
  after(() => h.app.close());

  const quiz = () => `/enrollments/${enrollmentId}/lessons/${c.check.id}/blocks/${c.quiz.id}`;

  it('shows no answer of an unlimited quiz before it is passed', async () => {
    const asked = await h.api('POST', `${quiz()}/quiz-answer`, learner, { questionId: 'q_1', answer: 'a' });
    assert.deepEqual([asked.status, asked.data.code], [409, 'quiz_not_finished']);
    const blank = await h.api('POST', `${quiz()}/quiz-submit`, learner, { answers: {} });
    assert.deepEqual(blank.data.toReview[0].correctAnswerText, []);
    assert.equal((await h.api('POST', `${quiz()}/quiz-submit`, learner, { answers: { q_1: 'b' } })).data.passed, true);
    assert.equal((await h.api('POST', `${quiz()}/quiz-answer`, learner, { questionId: 'q_1', answer: 'a' })).status, 200);
  });

  it('keeps live feedback on a quiz with no pass mark', async () => {
    const other = await publishedCourse(h, admin);
    await h.db.lessonBlock.update({ where: { id: other.quiz.id }, data: { contentJson: { questions: QUIZ.questions } } });
    const id = await assign(h, admin, other.course.id, learner);
    const res = await h.api('POST', `/enrollments/${id}/lessons/${other.check.id}/blocks/${other.quiz.id}/quiz-answer`, learner, { questionId: 'q_1', answer: 'a' });
    assert.equal(res.status, 200);
  });

  it('shows a manager no result of a course one person takes', async () => {
    await h.api('POST', `${`/enrollments/${enrollmentId}/lessons/${c.check.id}`}/open`, learner);
    await h.api('POST', `/enrollments/${enrollmentId}/lessons/${c.check.id}/complete`, learner);
    await h.db.courseCompletionStats.create({ data: { courseId: c.course.id, date: new Date(), enrolledCount: 1, completedCount: 1, avgProgressPct: 100 } });
    const overview = (await h.api('GET', `/analytics/org-overview?courseId=${c.course.id}`, manager)).data;
    assert.deepEqual([overview.courseCompletion, overview.completionRate, overview.funnel.completed], [[], 0, 0]);
    assert.deepEqual((await h.api('GET', `/analytics/course/${c.course.id}`, manager)).data, []);
    for (const type of ['completion_by_person', 'completion_by_course', 'certificate_register', 'acknowledgements']) {
      const res = await h.api('POST', '/reports/export', manager, { type, period: 'all_time', format: 'csv', pseudonymise: true, courseId: c.course.id });
      assert.equal(res.data.status, 'empty', type);
    }
    assert.equal((await h.api('GET', `/analytics/org-overview?courseId=${c.course.id}`, admin)).data.funnel.completed, 1);
  });

  it('puts no certificate number next to a pseudonym', async () => {
    const res = await h.api('POST', '/reports/export', admin, { type: 'certificate_register', period: 'all_time', format: 'csv', pseudonymise: true, courseId: c.course.id });
    const csv = (await h.api('GET', new URL(res.data.downloadUrl).pathname)).data;
    assert.doesNotMatch(csv, /SCH-\d{4}-\d{5}/);
  });
});
