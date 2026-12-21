import { correctAnswerText, givenAnswerText, hasAnswerKey, isQuestionCorrect } from './grading';

const options = [
  { id: 'a', text: 'True' },
  { id: 'b', text: 'False' },
];

describe('choice questions', () => {
  it('scores single questions (and a true/false pair) by option id', () => {
    const q = { options, correctOptionId: 'a' };
    expect(isQuestionCorrect(q, 'a')).toBe(true);
    expect(isQuestionCorrect(q, 'b')).toBe(false);
    expect(isQuestionCorrect(q, undefined)).toBe(false);
    expect(isQuestionCorrect(q, ['a'])).toBe(false);
  });

  it('scores multiple questions only for the exact set', () => {
    const q = { type: 'multiple' as const, options, correctOptionIds: ['a', 'b'] };
    expect(isQuestionCorrect(q, ['b', 'a'])).toBe(true);
    expect(isQuestionCorrect(q, ['a'])).toBe(false);
    expect(isQuestionCorrect(q, ['a', 'b', 'c'])).toBe(false);
  });
});

describe('text questions', () => {
  const q = { type: 'text' as const, options: [], acceptedAnswers: ['Datenschutz', 'data protection'] };

  it('ignores capitals and extra spaces and accepts any listed answer', () => {
    expect(isQuestionCorrect(q, '  DATENSCHUTZ ')).toBe(true);
    expect(isQuestionCorrect(q, 'Data   Protection')).toBe(true);
  });

  it('rejects other answers, empty answers and answers that are not text', () => {
    expect(isQuestionCorrect(q, 'privacy')).toBe(false);
    expect(isQuestionCorrect(q, '   ')).toBe(false);
    expect(isQuestionCorrect(q, ['Datenschutz'])).toBe(false);
    expect(isQuestionCorrect(q, 'x'.repeat(501))).toBe(false);
  });

  it('never accepts anything when no answer is accepted', () => {
    expect(isQuestionCorrect({ type: 'text', options: [] }, 'anything')).toBe(false);
    expect(isQuestionCorrect({ type: 'text', options: [], acceptedAnswers: [''] }, '')).toBe(false);
  });
});

describe('numeric questions', () => {
  it('accepts the exact number, a comma as decimal mark and a number inside the tolerance', () => {
    const q = { type: 'numeric' as const, options: [], numericAnswer: 3.5, tolerance: 0.1 };
    expect(isQuestionCorrect(q, '3.5')).toBe(true);
    expect(isQuestionCorrect(q, '3,5')).toBe(true);
    expect(isQuestionCorrect(q, '3.58')).toBe(true);
    expect(isQuestionCorrect(q, '3.7')).toBe(false);
  });

  it('is exact without a tolerance and survives float error', () => {
    const q = { type: 'numeric' as const, options: [], numericAnswer: 0.3 };
    expect(isQuestionCorrect(q, String(0.1 + 0.2))).toBe(true);
    expect(isQuestionCorrect(q, '0.31')).toBe(false);
  });

  it('rejects text that is not a plain number', () => {
    const q = { type: 'numeric' as const, options: [], numericAnswer: 10 };
    for (const bad of ['', 'ten', '1e1', '10abc', '0x0A', 'Infinity', '10 20']) expect(isQuestionCorrect(q, bad)).toBe(false);
  });
});

describe('review text', () => {
  it('names the right answer and the given answer for each type', () => {
    expect(correctAnswerText({ options, correctOptionId: 'b' })).toEqual(['False']);
    expect(correctAnswerText({ type: 'text', options: [], acceptedAnswers: ['Ja', 'Yes'] })).toEqual(['Ja']);
    expect(correctAnswerText({ type: 'numeric', options: [], numericAnswer: 5, tolerance: 0.5 })).toEqual(['5 (± 0.5)']);
    expect(givenAnswerText({ options }, 'a')).toEqual(['True']);
    expect(givenAnswerText({ type: 'text', options: [] }, '  hello ')).toEqual(['hello']);
    expect(givenAnswerText({ type: 'numeric', options: [] }, undefined)).toEqual([]);
  });
});

describe('answer key check', () => {
  it('needs a usable key for every type', () => {
    expect(hasAnswerKey({ options, correctOptionId: 'a' })).toBe(true);
    expect(hasAnswerKey({ options })).toBe(false);
    expect(hasAnswerKey({ options, correctOptionId: 'zzz' })).toBe(false);
    expect(hasAnswerKey({ type: 'multiple', options, correctOptionIds: ['a', 'b'] })).toBe(true);
    expect(hasAnswerKey({ type: 'text', options: [], acceptedAnswers: ['yes'] })).toBe(true);
    expect(hasAnswerKey({ type: 'text', options: [], acceptedAnswers: ['  '] })).toBe(false);
    expect(hasAnswerKey({ type: 'numeric', options: [], numericAnswer: 0 })).toBe(true);
    expect(hasAnswerKey({ type: 'numeric', options: [] })).toBe(false);
  });
});
