import { randomUUID } from 'crypto';
import { toQuestions, stubQuestions, type DraftQuestion } from './questions';
import { isQuestionCorrect } from '../assignments/grading';
import { rewriteSpec } from './block-rewrite';

jest.mock('crypto', () => {
  const actual = jest.requireActual('crypto');
  return { ...actual, randomUUID: jest.fn(actual.randomUUID) };
});

const empty = { options: [], correct: [], pairs: [], answers: [], explanation: 'Because.', topic: 'T' };
type Stored = Parameters<typeof isQuestionCorrect>[0] & { id: string; correctOptionId: string; correctOptionIds: string[]; style?: string; options: { id: string }[]; pairs: { correctOptionId: string }[] };
const q = (extra: Partial<DraftQuestion>): DraftQuestion => ({ ...empty, type: 'single', prompt: 'Question?', ...extra });

describe('toQuestions', () => {
  it('stores every kind so the grader accepts the right answer', () => {
    const [single, fill, order, match, mark] = toQuestions(stubQuestions(5), 5) as Stored[];
    expect(isQuestionCorrect(single, single.correctOptionId)).toBe(true);
    expect(isQuestionCorrect(fill, ['yes'])).toBe(true);
    expect(isQuestionCorrect(order, order.options.map((o: { id: string }) => o.id))).toBe(true);
    expect(isQuestionCorrect(match, match.pairs.map((p: { correctOptionId: string }) => p.correctOptionId))).toBe(true);
    expect(mark.style).toBe('words');
    expect(isQuestionCorrect(mark, mark.correctOptionIds)).toBe(true);
    expect(isQuestionCorrect(mark, [mark.options[0].id])).toBe(false);
  });

  it('does not store the order in the ids, so the learner cannot read the answer from them', () => {
    const random = jest.mocked(randomUUID);
    for (const id of ['d', 'c', 'b', 'a']) random.mockReturnValueOnce(id as ReturnType<typeof randomUUID>);
    const [order] = toQuestions([q({ type: 'order', options: ['first', 'second', 'third', 'fourth'] })], 1) as Stored[];
    expect(order.options.map((o) => o.id)).toEqual(['d', 'c', 'b', 'a']);
  });

  it('drops questions that do not hold together', () => {
    const bad = [
      q({ options: ['A', 'B'], correct: [] }),
      q({ options: ['A', 'B'], correct: [5] }),
      q({ type: 'fill_blank', prompt: 'No gap here.', answers: ['x'] }),
      q({ type: 'fill_blank', prompt: 'One ___ gap.', answers: ['x', 'y'] }),
      q({ type: 'match', pairs: [{ left: 'A', right: 'same' }, { left: 'B', right: 'same' }] }),
      q({ type: 'order', options: ['a', 'b'] }),
      q({ type: 'multiple', options: ['a', 'b', 'c'], correct: [0] }),
      q({ prompt: '  ' }),
    ];
    expect(toQuestions(bad, 10)).toEqual([]);
  });

  it('keeps the limit and numbers the questions', () => {
    const out = toQuestions(stubQuestions(5), 3);
    expect(out.map((o) => o.id)).toEqual(['q_1', 'q_2', 'q_3']);
  });
});

describe('rewriteSpec', () => {
  it('builds content back into the shape the block stores', () => {
    const spec = rewriteSpec('interactive', { kind: 'accordion', items: [] })!;
    expect(spec.build({ items: [{ title: 'A', body: 'x' }, { title: 'B', body: '**y**' }] }, { kind: 'accordion' })).toEqual({ kind: 'accordion', items: [{ title: 'A', body: 'x' }, { title: 'B', body: 'y' }] });
    expect(spec.build({ items: [{ title: 'A', body: 'x' }] }, {})).toBeNull();
    const section = rewriteSpec('text', { heading: 'Old', body: '<h3>Old</h3>' })!;
    expect(section.build({ heading: 'New', bodyHtml: '<p>Hi <strong>you</strong></p><script>x</script>' }, { heading: 'Old' })).toEqual({ heading: 'New', body: '<h3>New</h3><p>Hi <strong>you</strong></p>' });
  });

  it('refuses blocks the AI cannot write', () => {
    expect(rewriteSpec('video', {})).toBeNull();
    expect(rewriteSpec('image', {})).toBeNull();
    expect(rewriteSpec('text', { variant: 'cards' })).toBeNull();
  });
});
