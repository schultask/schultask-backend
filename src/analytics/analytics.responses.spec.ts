import { AnalyticsService } from './analytics.service';

const questions = [
  { id: 'q1', type: 'survey', prompt: 'How was it?', explanation: '', options: [{ id: 'a', text: 'Good', isCorrect: false }, { id: 'b', text: 'Bad', isCorrect: false }] },
  { id: 'q2', type: 'essay', prompt: 'Any comment?', explanation: '', options: [] },
  { id: 'q3', type: 'single', prompt: 'Graded', explanation: '', options: [{ id: 'x', text: 'X', isCorrect: true }, { id: 'y', text: 'Y', isCorrect: false }] },
];

const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n));
const event = (userId: string, n: number, responses: Record<string, string>) => ({ userId, objectId: 'block1', createdAt: at(n), result: { responses } });

function service(events: ReturnType<typeof event>[]) {
  const prisma = {
    lessonBlock: { findMany: async () => [{ id: 'block1', sortOrder: 0, contentJson: { questions, passingScorePct: 0 }, lesson: { id: 'l1', title: 'Lesson', sortOrder: 0, module: { sortOrder: 0 } } }] },
    learningEvent: { findMany: async () => events },
    user: { findMany: async () => [...new Set(events.map((e) => e.userId))].map((id) => ({ id, name: `Name ${id}` })) },
  };
  return new AnalyticsService(prisma as never, { findCourseOrThrow: async () => ({}) } as never);
}

describe('survey and essay responses', () => {
  it('lists only survey and essay questions', async () => {
    const r = await service([]).responses({} as never, 'c1', true);
    expect(r.questions.map((q) => q.questionId)).toEqual(['q1', 'q2']);
  });

  it('counts only the latest attempt of each learner', async () => {
    const r = await service([event('u1', 1, { q1: 'a' }), event('u1', 2, { q1: 'b' }), event('u2', 3, { q1: 'b' })]).responses({} as never, 'c1', true);
    const survey = r.questions[0];
    expect(survey.answeredCount).toBe(2);
    expect(survey.options.map((o) => [o.id, o.count, o.pct])).toEqual([['a', 0, 0], ['b', 2, 100]]);
  });

  it('gives essay text with names when named results are on, newest first', async () => {
    const r = await service([event('u1', 1, { q2: 'first' }), event('u2', 2, { q2: 'second' })]).responses({} as never, 'c1', true);
    expect(r.questions[1].answers).toEqual([
      { text: 'second', at: at(2).toISOString(), name: 'Name u2' },
      { text: 'first', at: at(1).toISOString(), name: 'Name u1' },
    ]);
  });

  it('hides a question answered by fewer than 5 people when names are off, and never gives names', async () => {
    const few = await service([event('u1', 1, { q2: 'secret' }), event('u2', 2, { q2: 'text' })]).responses({} as never, 'c1', false);
    expect(few.questions[1]).toMatchObject({ shown: false, answeredCount: 2, answers: [] });

    const five = await service(['u1', 'u2', 'u3', 'u4', 'u5'].map((u, i) => event(u, i, { q2: `from ${u}` }))).responses({} as never, 'c1', false);
    expect(five.questions[1].shown).toBe(true);
    expect(five.questions[1].answers.every((a) => a.name === null)).toBe(true);
  });
});
