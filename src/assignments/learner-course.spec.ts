import { completionBlocker, CourseTree, enrollmentProgress } from './learner-course';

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
    expect(completionBlocker(course, 'quiz', none, new Set(['b-quiz']))).toBeNull();
  });

  // TS-FA2.1.7-2
  it('rejects a quiz lesson whose quiz is not passed, and names the block', () => {
    expect(completionBlocker(course, 'quiz', none, none)).toEqual({ code: 'blocks_incomplete', blockIds: ['b-quiz'] });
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
