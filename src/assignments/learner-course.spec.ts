import {
  learnerProgress,
  lessonMinSeconds,
  minimumTimeLeft, completionBlocker, CourseTree, enrollmentProgress, quizAccess, quizAttemptLimit, quizMaxAttempts } from './learner-course';

// Requirement FA2.1.7: the server applies the completion rule, so a direct
// call cannot complete a lesson whose rule is not fulfilled.

const quiz = { questions: [{ id: 'q1', prompt: 'p', options: [{ id: 'a', text: 'A' }], correctOptionId: 'a' }], passingScorePct: 80 };

function block(id: string, type: string, contentJson: unknown = null) {
  return { id, type, contentJson };
}
function lesson(id: string, blocks: unknown[], required = true) {
  return { id, required, blocks };
}
// Module 1: a reading lesson and a quiz lesson. Module 2: one reading lesson.
const course = {
  modules: [
    { lessons: [lesson('reading', [block('b-text', 'text')]), lesson('quiz', [block('b-text2', 'text'), block('b-quiz', 'quiz', quiz)])] },
    { lessons: [lesson('later', [block('b-text3', 'text')]), lesson('optional', [], false)] },
  ],
} as unknown as CourseTree;

const none = new Set<string>();

describe('completionBlocker', () => {
  it('lets a lesson with no gated block be completed', () => {
    expect(completionBlocker(course, 'reading', none, none)).toBeNull();
  });

  // TS-FA2.1.7-1
  it('lets a quiz lesson be completed once the quiz block is passed', () => {
    expect(completionBlocker(course, 'quiz', new Set(['reading']), new Set(['b-quiz']))).toBeNull();
  });

  // TS-FA2.1.7-2
  it('rejects a quiz lesson whose quiz is not passed, and names the block', () => {
    expect(completionBlocker(course, 'quiz', new Set(['reading']), none)).toEqual({ code: 'blocks_incomplete', blockIds: ['b-quiz'] });
  });

  it('rejects a lesson while an earlier lesson of its own module is not done', () => {
    expect(completionBlocker(course, 'quiz', none, new Set(['b-quiz']))).toEqual({ code: 'lesson_locked' });
  });

  it('does not make an optional lesson hold up the ones after it', () => {
    const tree = { modules: [{ lessons: [lesson('skip', [], false), lesson('next', [block('b', 'text')])] }] } as unknown as CourseTree;
    expect(completionBlocker(tree, 'next', none, none)).toBeNull();
  });

  it('rejects a lesson in a module that is still locked', () => {
    expect(completionBlocker(course, 'later', new Set(['reading']), none)).toEqual({ code: 'lesson_locked' });
  });

  it('opens the next module when every required lesson before it is done', () => {
    expect(completionBlocker(course, 'later', new Set(['reading', 'quiz']), none)).toBeNull();
  });

  it('does not gate on a quiz block that has no questions', () => {
    const empty = { modules: [{ lessons: [lesson('l', [block('b', 'quiz', { questions: [] })])] }] } as unknown as CourseTree;
    expect(completionBlocker(empty, 'l', none, none)).toBeNull();
  });
});

describe('enrollmentProgress', () => {
  it('counts required lessons only', () => {
    expect(enrollmentProgress(course, new Set(['reading']))).toBe(33);
    expect(enrollmentProgress(course, new Set(['reading', 'quiz', 'later']))).toBe(100);
    expect(enrollmentProgress(course, new Set(['optional']))).toBe(0);
  });

  it('counts every lesson when none is required', () => {
    const allOptional = { modules: [{ lessons: [lesson('a', [], false), lesson('b', [], false)] }] } as unknown as CourseTree;
    expect(enrollmentProgress(allOptional, new Set(['a']))).toBe(50);
  });
});

// The attempt limit and the answer key (FA2.2.13, FA2.2.17).
describe('quizAccess', () => {
  it('never stops submissions when the quiz has no limit', () => {
    expect(quizAccess(0, false, 0, 0).canSubmit).toBe(true);
    expect(quizAccess(500, false, 0, 0).canSubmit).toBe(true);
  });

  it('shows the answers on an unlimited quiz, which is practice', () => {
    expect(quizAccess(0, false, 0, 0).canSeeAnswers).toBe(true);
  });

  it('lets a learner submit until the limit, and hides the answers meanwhile', () => {
    expect(quizAccess(2, false, 3, 0)).toEqual({ canSubmit: true, canSeeAnswers: false });
  });

  it('stops submissions at the limit and then shows the answers', () => {
    expect(quizAccess(3, false, 3, 0)).toEqual({ canSubmit: false, canSeeAnswers: true });
  });

  it('shows the answers once the quiz is passed, limit or not', () => {
    expect(quizAccess(1, true, 0, 0).canSeeAnswers).toBe(true);
    expect(quizAccess(1, true, 3, 0).canSeeAnswers).toBe(true);
  });
});

describe('quizMaxAttempts', () => {
  it('reads a positive whole number and treats everything else as unlimited', () => {
    const q = (maxAttempts?: unknown) => ({ questions: [], maxAttempts }) as never;
    expect(quizMaxAttempts(q(3))).toBe(3);
    expect(quizMaxAttempts(q())).toBe(0);
    for (const bad of [0, -1, 2.5, '3', null]) expect(quizMaxAttempts(q(bad))).toBe(0);
  });
});

describe('quizAttemptLimit', () => {
  const q = (maxAttempts?: number) => ({ questions: [], maxAttempts }) as never;

  it('adds the manager grants to the quiz limit', () => {
    expect(quizAttemptLimit(q(3), 0)).toBe(3);
    expect(quizAttemptLimit(q(3), 2)).toBe(5);
  });

  it('stays unlimited when the quiz has no limit, grants or not', () => {
    expect(quizAttemptLimit(q(), 0)).toBe(0);
    expect(quizAttemptLimit(q(), 4)).toBe(0);
  });

  it('opens submitting again once a grant raises the limit', () => {
    expect(quizAccess(3, false, quizAttemptLimit(q(3), 0), 0).canSubmit).toBe(false);
    expect(quizAccess(3, false, quizAttemptLimit(q(3), 2), 0).canSubmit).toBe(true);
  });
});

describe('minimum time rule', () => {
  it('sums the text blocks minimums and ignores other blocks and bad values', () => {
    const blocks = [
      { type: 'text', contentJson: { body: 'a', minSeconds: 30 } },
      { type: 'text', contentJson: { body: 'b', minSeconds: 20.9 } },
      { type: 'text', contentJson: { body: 'c', minSeconds: -5 } },
      { type: 'text', contentJson: { body: 'd', minSeconds: 'ten' } },
      { type: 'text', contentJson: null },
      { type: 'video', contentJson: { minSeconds: 99 } },
    ];
    expect(lessonMinSeconds(blocks)).toBe(50);
  });

  it('caps one block at an hour', () => {
    expect(lessonMinSeconds([{ type: 'text', contentJson: { minSeconds: 999999 } }])).toBe(3600);
  });

  it('says how long is left, before and after the time has passed', () => {
    const opened = new Date('2026-01-01T10:00:00Z');
    expect(minimumTimeLeft(30, opened, new Date('2026-01-01T10:00:10Z'))).toBe(20);
    expect(minimumTimeLeft(30, opened, new Date('2026-01-01T10:00:35Z'))).toBe(0);
    expect(minimumTimeLeft(0, null, new Date())).toBe(0);
    expect(minimumTimeLeft(30, null, new Date())).toBe(30);
  });
});

describe('acknowledgement blocks (FA2.1.7 "acknowledged")', () => {
  const course = {
    modules: [{ id: 'm1', lessons: [lesson('l1', [block('b1', 'text'), block('ack', 'acknowledgement', { text: 'I read the policy' })])] }],
  } as unknown as CourseTree;

  it('blocks the lesson until the acknowledgement is confirmed', () => {
    expect(completionBlocker(course, 'l1', new Set(), new Set())).toEqual({ code: 'blocks_incomplete', blockIds: ['ack'] });
    expect(completionBlocker(course, 'l1', new Set(), new Set(['ack']))).toBeNull();
  });

  it('does not block on an acknowledgement with no statement', () => {
    const empty = { modules: [{ id: 'm1', lessons: [lesson('l1', [block('ack', 'acknowledgement', { text: '  ' })])] }] } as unknown as CourseTree;
    expect(completionBlocker(empty, 'l1', new Set(), new Set())).toBeNull();
  });
});

describe('learnerProgress order', () => {
  const tree = {
    modules: [
      { id: 'm0', title: 'M0', lessons: [lesson('reading', [block('b1', 'text')]), lesson('quiz', [block('b2', 'text')])] },
      { id: 'm1', title: 'M1', lessons: [lesson('later', [block('b3', 'text')])] },
    ],
  } as unknown as CourseTree;
  const status = (completed: string[]) =>
    Object.fromEntries(Object.entries(learnerProgress(tree, new Set(completed), true, new Map(), new Map()).lessonMeta).map(([id, m]) => [id, m.status]));

  it('opens lessons one after the other, even inside one module', () => {
    expect(status([])).toMatchObject({ reading: 'in_progress', quiz: 'locked', later: 'locked' });
    expect(status(['reading'])).toMatchObject({ reading: 'completed', quiz: 'in_progress', later: 'locked' });
    expect(status(['reading', 'quiz'])).toMatchObject({ quiz: 'completed', later: 'in_progress' });
  });
});
