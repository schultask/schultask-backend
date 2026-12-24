// Boots the compiled app (run `npm run build` first; `npm run test:e2e` does it).
const { ValidationPipe } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const bcrypt = require('bcrypt');
const { AppModule } = require('../dist/app.module');
const { REDIS_CLIENT } = require('../dist/redis/redis.module');
const { PrismaService } = require('../dist/prisma/prisma.service');
const { REDIS_CLIENT } = require('../dist/redis/redis.module');

const PASSWORD = 'Zq7!vLm2#pTx9wRb';
let seq = 0;

async function startApp() {
  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const db = app.get(PrismaService);
  // Every test logs in from 127.0.0.1, so counters from earlier runs would hit the per-IP limits.
  const redis = app.get(REDIS_CLIENT);
  const counters = await redis.keys('rate:*');
  if (counters.length) await redis.del(...counters);

  async function api(method, path, who, body) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(who ? { authorization: `Bearer ${who.token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, data };
  }

  // Every test signs in from one address, so the sign-in limit is cleared first (throwaway Redis only).
  async function login(email) {
    const redis = app.get(REDIS_CLIENT);
    for (const key of await redis.keys('rate:*')) await redis.del(key);
    const res = await api('POST', '/auth/login', undefined, { email, password: PASSWORD });
    if (!res.data.accessToken) throw new Error(`login ${email}: ${JSON.stringify(res.data)}`);
    const user = await db.user.findFirstOrThrow({ where: { email } });
    return { id: user.id, token: res.data.accessToken, orgId: user.orgId, email };
  }

  // A new company with its admin. Rows are written directly, so the tests do not depend on mail or sign-up limits.
  async function company() {
    const tag = `${Date.now()}-${++seq}`;
    const org = await db.organization.create({ data: { name: `Org ${tag}` } });
    async function person(role, name = role) {
      const email = `${name}-${tag}@example.test`.toLowerCase();
      const systemRole = await db.role.findFirstOrThrow({ where: { name: role, orgId: null } });
      await db.user.create({
        data: { orgId: org.id, email, name, passwordHash: await bcrypt.hash(PASSWORD, 4), userRoles: { create: { roleId: systemRole.id } } },
      });
      return login(email);
    }
    return { org, person };
  }

  return { app, db, api, company };
}

const QUIZ = {
  passingScorePct: 100,
  maxAttempts: 3,
  questions: [{ id: 'q_1', prompt: 'Pick b', options: [{ id: 'a', text: 'No' }, { id: 'b', text: 'Yes' }], correctOptionId: 'b', explanation: 'Because b.' }],
};

// A published course with one reading lesson and one quiz lesson.
async function publishedCourse(h, admin) {
  const course = await h.db.course.create({
    data: {
      orgId: admin.orgId,
      createdBy: admin.id,
      title: 'Fire safety',
      status: 'published',
      publishedAt: new Date(),
      modules: {
        create: {
          title: 'Basics',
          lessons: {
            create: [
              { title: 'Read', sortOrder: 0, durationMinutes: 10, blocks: { create: { type: 'text', contentJson: { text: 'Leave the building.' } } } },
              { title: 'Check', sortOrder: 1, durationMinutes: 9, blocks: { create: { type: 'quiz', contentJson: QUIZ } } },
            ],
          },
        },
      },
    },
    include: { modules: { include: { lessons: { include: { blocks: true }, orderBy: { sortOrder: 'asc' } } } } },
  });
  const [read, check] = course.modules[0].lessons;
  return { course, read, check, quiz: check.blocks[0], text: read.blocks[0] };
}

async function assign(h, admin, courseId, learner, dueDate) {
  const res = await h.api('POST', '/assignments', admin, { courseId, userIds: [learner.id], dueDate });
  if (res.status !== 201) throw new Error(`assign: ${res.status} ${JSON.stringify(res.data)}`);
  return (await h.db.enrollment.findFirstOrThrow({ where: { courseId, userId: learner.id } })).id;
}

module.exports = { startApp, publishedCourse, assign, QUIZ };
