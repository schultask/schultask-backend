import { practiceFeedback } from './learner-course';
import { correctAnswerText, givenAnswerText, hasAnswerKey, isGraded, isQuestionCorrect, learnerQuestion, personalityOutcome, recordedAnswer, type GradedQuestion } from './grading';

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

describe('fill in the blanks', () => {
  const q: GradedQuestion = { type: 'fill_blank', prompt: 'The ___ is the capital of ___.', options: [], blanks: [['Paris'], ['France', 'Frankreich']] };
  it('needs every gap right, ignoring capitals and spaces', () => {
    expect(isQuestionCorrect(q, ['paris', ' Frankreich '])).toBe(true);
    expect(isQuestionCorrect(q, ['paris', 'Spain'])).toBe(false);
    expect(isQuestionCorrect(q, ['paris'])).toBe(false);
    expect(isQuestionCorrect(q, ['', ''])).toBe(false);
    expect(isQuestionCorrect(q, 'paris')).toBe(false);
  });
  it('has a key only when the gaps and answers line up', () => {
    expect(hasAnswerKey(q)).toBe(true);
    expect(hasAnswerKey({ ...q, blanks: [['Paris']] })).toBe(false);
    expect(hasAnswerKey({ ...q, blanks: [[''], ['x']] })).toBe(false);
  });
  it('shows a word bank with the answers and distractors but not which gap each fits', () => {
    const shown = learnerQuestion({ ...q, id: 'q1', wordBank: true, distractors: ['Spain'] });
    expect(shown).toMatchObject({ blankCount: 2, wordBank: ['France', 'Paris', 'Spain'] });
    expect(shown).not.toHaveProperty('blanks');
    expect(learnerQuestion({ ...q, id: 'q1' })).toMatchObject({ wordBank: undefined });
  });
});

describe('matching', () => {
  const q: GradedQuestion = {
    type: 'match',
    options: [{ id: 'r1', text: 'Berlin' }, { id: 'r2', text: 'Paris' }],
    pairs: [{ id: 'p1', left: 'Germany', correctOptionId: 'r1' }, { id: 'p2', left: 'France', correctOptionId: 'r2' }],
  };
  it('needs every pair right', () => {
    expect(isQuestionCorrect(q, ['r1', 'r2'])).toBe(true);
    expect(isQuestionCorrect(q, ['r2', 'r1'])).toBe(false);
    expect(isQuestionCorrect(q, ['r1'])).toBe(false);
  });
  it('keeps the key out of what the learner gets and words the review', () => {
    expect(JSON.stringify(learnerQuestion({ ...q, id: 'q', prompt: 'Match' }))).not.toContain('correctOptionId');
    expect(correctAnswerText(q)).toEqual(['Germany → Berlin', 'France → Paris']);
    expect(givenAnswerText(q, ['r2', 'r1'])).toEqual(['Germany → Paris', 'France → Berlin']);
    expect(hasAnswerKey(q)).toBe(true);
    expect(hasAnswerKey({ ...q, pairs: [{ id: 'p1', left: 'x', correctOptionId: 'zz' }] })).toBe(false);
  });
});

describe('ordering', () => {
  const q: GradedQuestion = { type: 'order', options: [{ id: 'a', text: 'First' }, { id: 'b', text: 'Second' }, { id: 'c', text: 'Third' }] };
  it('needs the exact order', () => {
    expect(isQuestionCorrect(q, ['a', 'b', 'c'])).toBe(true);
    expect(isQuestionCorrect(q, ['b', 'a', 'c'])).toBe(false);
    expect(isQuestionCorrect(q, ['a', 'b'])).toBe(false);
  });
  it('never shows the items in the right order', () => {
    const shown = learnerQuestion({ ...q, id: 'q', prompt: 'Sort' }) as { options: { id: string }[] };
    expect(shown.options.map((o) => o.id)).not.toEqual(['a', 'b', 'c']);
    expect(shown.options).toHaveLength(3);
  });
});

describe('hotspot questions', () => {
  const q: GradedQuestion = { type: 'hotspot', options: [], imageBlockId: 'img', regions: [{ x: 10, y: 20, w: 30, h: 20 }, { x: 70, y: 70, w: 10, h: 10 }] };
  it('is right for a click inside any region, edges included', () => {
    expect(isQuestionCorrect(q, '25,30')).toBe(true);
    expect(isQuestionCorrect(q, '75.5,70')).toBe(true);
    expect(isQuestionCorrect(q, '10,20')).toBe(true);
    expect(isQuestionCorrect(q, '50,50')).toBe(false);
  });
  it('refuses a malformed click', () => {
    for (const bad of ['', 'x,y', '25', '25,30,1', '101,5', '-5,5', ['25', '30']]) expect(isQuestionCorrect(q, bad as string)).toBe(false);
  });
  it('needs an image and at least one region inside the picture', () => {
    expect(hasAnswerKey(q)).toBe(true);
    expect(hasAnswerKey({ ...q, imageBlockId: undefined })).toBe(false);
    expect(hasAnswerKey({ ...q, regions: [] })).toBe(false);
    expect(hasAnswerKey({ ...q, regions: [{ x: 90, y: 0, w: 20, h: 5 }] })).toBe(false);
  });
  it('does not send the regions to the learner', () => {
    expect(JSON.stringify(learnerQuestion({ ...q, id: 'q' }))).not.toContain('regions');
  });
});

describe('questions without a right answer', () => {
  const survey: GradedQuestion = { type: 'survey', options };
  const personality: GradedQuestion & { id: string } = { id: 'p1', type: 'personality', options: [{ id: 'a', text: 'Plan', outcome: 'Planner' }, { id: 'b', text: 'Wing it', outcome: 'Improviser' }] };
  it('are not graded and never count as correct', () => {
    for (const t of ['survey', 'essay', 'personality'] as const) {
      expect(isGraded({ type: t, options })).toBe(false);
      expect(isQuestionCorrect({ type: t, options }, 'a')).toBe(false);
    }
    expect(isGraded({ type: 'single', options })).toBe(true);
  });
  it('need the right setup to publish', () => {
    expect(hasAnswerKey(survey)).toBe(true);
    expect(hasAnswerKey({ type: 'survey', options: [options[0]] })).toBe(false);
    expect(hasAnswerKey({ type: 'essay', options: [] })).toBe(true);
    expect(hasAnswerKey(personality)).toBe(true);
    expect(hasAnswerKey({ ...personality, options: [{ id: 'a', text: 'Plan', outcome: 'Planner' }, { id: 'b', text: 'Wing it' }] })).toBe(false);
  });
  it('keep only a valid choice or a trimmed, capped essay', () => {
    expect(recordedAnswer(survey, 'a')).toBe('a');
    expect(recordedAnswer(survey, 'zzz')).toBeNull();
    expect(recordedAnswer({ type: 'essay', options: [] }, '  my view  ')).toBe('my view');
    expect(recordedAnswer({ type: 'essay', options: [] }, 'x'.repeat(5000))).toHaveLength(2000);
    expect(recordedAnswer({ type: 'essay', options: [] }, ['x'])).toBeNull();
  });
  it('pick the most chosen outcome, first reached on a tie', () => {
    const second = { ...personality, id: 'p2' };
    expect(personalityOutcome([personality, second], { p1: 'a', p2: 'a' })).toBe('Planner');
    expect(personalityOutcome([personality, second], { p1: 'b', p2: 'a' })).toBe('Improviser');
    expect(personalityOutcome([personality], {})).toBeNull();
  });
});

describe('practice feedback', () => {
  const content = { questions: [{ id: 'q1', type: 'single', prompt: 'P', options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], correctOptionId: 'b', explanation: 'Because B.' }] };

  it('tells at once whether the answer is right and why', () => {
    expect(practiceFeedback(content, { questionId: 'q1', answer: 'b' })).toMatchObject({ correct: true, explanation: 'Because B.', correctOptionIds: ['b'] });
    expect(practiceFeedback(content, { questionId: 'q1', answer: 'a' })).toMatchObject({ correct: false, correctOptionIds: ['b'] });
  });

  it('refuses a question that is not in the block', () => {
    expect(() => practiceFeedback(content, { questionId: 'nope', answer: 'a' })).toThrow('Question not found');
    expect(() => practiceFeedback({}, { questionId: 'q1', answer: 'a' })).toThrow('Question not found');
  });
});
