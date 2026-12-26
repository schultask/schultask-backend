const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { assign, publishedCourse, startApp } = require('./harness');
const { CourseRepeatService } = require('../dist/assignments/course-repeat.service');
const { StorageService } = require('../dist/storage/storage.service');

describe('edit lock, AI on published courses and course copy', () => {
  let h, admin, person;
  before(async () => {
    h = await startApp();
    ({ person } = await h.company());
    admin = await person('admin');
  });
  after(() => h.app.close());

  const newLearner = () => person('learner', `learner${Math.random().toString(36).slice(2, 8)}`);

  // One write for each place the lock is attached, plus the route that finds its course through a module.
  function writes(c) {
    const course = `/courses/${c.course.id}`;
    return [
      ['PATCH', course, { title: 'Changed' }],
      ['POST', `${course}/thumbnail`],
      ['POST', `${course}/modules`, { title: 'More' }],
      ['POST', `/modules/${c.read.moduleId}/lessons`, { title: 'More' }],
      ['POST', `/modules/${c.read.moduleId}/lessons/${c.read.id}/blocks`, { type: 'text', contentJson: { body: '<p>x</p>' } }],
      ['POST', `/ai/courses/${c.course.id}/sources`],
      ['DELETE', `/ai/courses/${c.course.id}/sources/any`],
    ];
  }

  async function started() {
    const learner = await newLearner();
    const c = await publishedCourse(h, admin);
    const enrollmentId = await assign(h, admin, c.course.id, learner);
    assert.ok((await h.api('POST', `/enrollments/${enrollmentId}/lessons/${c.read.id}/open`, learner)).status < 300);
    return { ...c, learner, enrollmentId };
  }

  it('lets an author edit a published course that no learner started, also when assigned', async () => {
    const c = await publishedCourse(h, admin);
    await assign(h, admin, c.course.id, await newLearner());
    assert.equal((await h.api('POST', `/modules/${c.read.moduleId}/lessons`, admin, { title: 'More' })).status, 201);
    // A change to a published course counts its version up. The server does that after it answers.
    const version = async () => (await h.db.course.findUniqueOrThrow({ where: { id: c.course.id } })).version;
    for (const end = Date.now() + 5000; (await version()) < 2 && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
    assert.equal(await version(), 2);
  });

  it('refuses every manual edit once a learner opened a lesson', async () => {
    const c = await started();
    for (const [method, path, body] of writes(c)) {
      const res = await h.api(method, path, admin, body);
      assert.deepEqual([res.status, res.data.code], [409, 'course_locked'], `${method} ${path}`);
    }
  });

  it('stays locked after a repeat cycle resets the learner', async () => {
    const c = await started();
    await h.db.course.update({ where: { id: c.course.id }, data: { repeatEveryMonths: 1 } });
    await h.db.enrollment.update({ where: { id: c.enrollmentId }, data: { status: 'completed', completedAt: new Date('2020-01-01'), cycleStartedAt: new Date('2020-01-01') } });
    await h.app.get(CourseRepeatService).restartDueCourses(new Date());
    assert.equal((await h.db.enrollment.findUniqueOrThrow({ where: { id: c.enrollmentId } })).startedAt, null);
    const res = await h.api('PATCH', `/courses/${c.course.id}`, admin, { title: 'Changed' });
    assert.deepEqual([res.status, res.data.code], [409, 'course_locked']);
  });

  it('puts an earlier lesson version back on an assigned course nobody started', async () => {
    const c = await publishedCourse(h, admin);
    await assign(h, admin, c.course.id, await newLearner());
    const version = await h.db.lessonVersion.create({ data: { lessonId: c.read.id, reason: 'ai_block', title: 'Read', blocks: [{ type: 'text', contentUrl: null, contentKey: null, contentJson: { body: '<p>Old</p>' } }] } });
    const res = await h.api('POST', `/modules/${c.read.moduleId}/lessons/${c.read.id}/versions/${version.id}/restore`, admin);
    assert.equal(res.status, 200, JSON.stringify(res.data));
  });

  it('does not publish while the AI is writing', async () => {
    const c = await publishedCourse(h, admin);
    await h.db.course.update({ where: { id: c.course.id }, data: { status: 'draft', aiJobId: '1' } });
    const res = await h.api('POST', `/courses/${c.course.id}/publish`, admin, {});
    assert.deepEqual([res.status, res.data.code], [409, 'draft_running']);
  });

  it('still lets the repeat interval change on a locked course', async () => {
    const c = await started();
    assert.equal((await h.api('PATCH', `/courses/${c.course.id}`, admin, { repeatEveryMonths: 12 })).status, 200);
  });

  it('refuses AI writes on a published course', async () => {
    const c = await publishedCourse(h, admin);
    const calls = [
      ['/ai/generate-outline', { courseId: c.course.id, description: 'More about fire' }],
      [`/ai/lessons/${c.read.id}/suggest`, { action: 'shorten' }],
      [`/ai/lessons/${c.read.id}/write`],
      [`/ai/lessons/${c.read.id}/regenerate`, {}],
      [`/ai/blocks/${c.text.id}/regenerate`, {}],
      [`/ai/courses/${c.course.id}/regenerate`, {}],
    ];
    for (const [path, body] of calls) {
      const res = await h.api('POST', path, admin, body);
      assert.deepEqual([res.status, res.data.code], [409, 'course_published'], path);
    }
  });

  it('copies a locked course into an editable draft with its own content and no learners', async () => {
    const c = await started();
    const res = await h.api('POST', `/courses/${c.course.id}/copy`, admin);
    assert.equal(res.status, 201, JSON.stringify(res.data));
    const copy = (await h.api('GET', `/courses/${res.data.id}`, admin)).data;
    assert.deepEqual([copy.status, copy.title, copy.learnerStartedAt], ['draft', 'Fire safety (copy)', null]);
    assert.deepEqual(copy.modules[0].lessons.map((l) => [l.title, l.blocks[0].type]), [['Read', 'text'], ['Check', 'quiz']]);
    assert.equal(await h.db.enrollment.count({ where: { courseId: res.data.id } }), 0);
    assert.equal((await h.api('PATCH', `/courses/${res.data.id}`, admin, { title: 'New edition' })).status, 200);
  });

  it('gives the copy its own uploaded files and source documents', async () => {
    const c = await publishedCourse(h, admin);
    const storage = h.app.get(StorageService);
    await storage.putObject('courses/Prüfung Übersicht (1).png', Buffer.from('picture'), 'text/plain');
    await h.db.lessonBlock.update({ where: { id: c.text.id }, data: { contentKey: 'courses/Prüfung Übersicht (1).png' } });
    await h.db.aiAttachment.create({ data: { orgId: admin.orgId, userId: admin.id, courseId: c.course.id, filename: 'law.pdf', text: 'Text of the law.' } });
    await h.db.lessonBlock.update({ where: { id: c.quiz.id }, data: { contentJson: { questions: [{ id: 'q', type: 'hotspot', imageBlockId: c.text.id }] } } });
    const res = await h.api('POST', `/courses/${c.course.id}/copy`, admin);
    assert.equal(res.status, 201, JSON.stringify(res.data));
    const copy = await h.db.course.findUniqueOrThrow({ where: { id: res.data.id }, include: { sources: true, modules: { include: { lessons: { include: { blocks: true }, orderBy: { sortOrder: 'asc' } } } } } });
    const key = copy.modules[0].lessons[0].blocks[0].contentKey;
    assert.ok(key.endsWith('/Prüfung Übersicht (1).png'), key);
    const [image, quiz] = copy.modules[0].lessons.map((l) => l.blocks[0]);
    assert.equal(quiz.contentJson.questions[0].imageBlockId, image.id);
    await storage.deleteObject('courses/Prüfung Übersicht (1).png');
    let body = '';
    for await (const chunk of await storage.getObjectStream(key)) body += chunk;
    assert.equal(body, 'picture');
    assert.deepEqual(copy.sources.map((s) => s.filename), ['law.pdf']);
  });

  it('does not copy the course of another company', async () => {
    const other = await h.company();
    const c = await publishedCourse(h, admin);
    assert.equal((await h.api('POST', `/courses/${c.course.id}/copy`, await other.person('admin'))).status, 404);
  });
});
