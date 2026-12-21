// Scoring of one quiz question on the server. The answer key never leaves it.
//
// Question types:
//   single (also when `type` is absent) and multiple: the learner picks option ids.
//   true/false is a single question with two options, so it needs nothing here.
//   text: a typed answer, correct when it equals one of `acceptedAnswers` (capitals and extra
//         spaces ignored).
//   numeric: a typed number, correct when it is within `tolerance` of `numericAnswer`
//         (a comma is accepted as the decimal mark).
export type GradedQuestion = {
  type?: 'single' | 'multiple' | 'text' | 'numeric';
  options: { id: string; text: string }[];
  correctOptionId?: string;
  correctOptionIds?: string[];
  acceptedAnswers?: string[];
  numericAnswer?: number;
  tolerance?: number;
};
export type Answer = string | string[];

const MAX_ANSWER_CHARS = 500;
const normalizeText = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('de');

function parseNumber(value: string): number | null {
  const cleaned = value.trim().replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

const asText = (answer: Answer | undefined) => (typeof answer === 'string' && answer.length <= MAX_ANSWER_CHARS ? answer : null);

// "multiple" scores correct only if the submitted set is exactly the correct set, so there is no
// partial credit and checking every box cannot win.
export function isQuestionCorrect(question: GradedQuestion, answer: Answer | undefined): boolean {
  switch (question.type) {
    case 'multiple': {
      const correct = new Set(question.correctOptionIds ?? []);
      const given = new Set(Array.isArray(answer) ? answer : answer ? [answer] : []);
      return given.size === correct.size && [...given].every((id) => correct.has(id));
    }
    case 'text': {
      const given = asText(answer);
      return given !== null && normalizeText(given) !== '' && (question.acceptedAnswers ?? []).some((a) => normalizeText(a) === normalizeText(given));
    }
    case 'numeric': {
      const given = asText(answer);
      const parsed = given === null ? null : parseNumber(given);
      if (parsed === null || typeof question.numericAnswer !== 'number') return false;
      const tolerance = typeof question.tolerance === 'number' && question.tolerance > 0 ? question.tolerance : 0;
      // A tiny slack keeps 0.1 + 0.2 style float error from failing an exact answer.
      return Math.abs(parsed - question.numericAnswer) <= tolerance + 1e-9;
    }
    default:
      return typeof answer === 'string' && answer === question.correctOptionId;
  }
}

// The right option ids, for choice questions. Typed questions have none.
export function correctOptionIds(question: GradedQuestion): string[] {
  if (question.type === 'text' || question.type === 'numeric') return [];
  return question.type === 'multiple' ? (question.correctOptionIds ?? []) : question.correctOptionId ? [question.correctOptionId] : [];
}

// The right answer as text, for the review after a submission.
export function correctAnswerText(question: GradedQuestion): string[] {
  if (question.type === 'text') return (question.acceptedAnswers ?? []).slice(0, 1);
  if (question.type === 'numeric') {
    if (typeof question.numericAnswer !== 'number') return [];
    const tolerance = typeof question.tolerance === 'number' && question.tolerance > 0 ? ` (± ${question.tolerance})` : '';
    return [`${question.numericAnswer}${tolerance}`];
  }
  const ids = correctOptionIds(question);
  return ids.map((id) => question.options.find((o) => o.id === id)?.text).filter((t): t is string => !!t);
}

// What the learner answered, as text, for the review.
export function givenAnswerText(question: GradedQuestion, given: Answer | undefined): string[] {
  if (question.type === 'text' || question.type === 'numeric') return typeof given === 'string' && given.trim() ? [given.trim().slice(0, MAX_ANSWER_CHARS)] : [];
  const ids = Array.isArray(given) ? given : given ? [given] : [];
  return ids.map((id) => question.options.find((o) => o.id === id)?.text).filter((t): t is string => !!t);
}

// Whether the author gave a usable answer key. Publishing is blocked for a question without one.
export function hasAnswerKey(question: GradedQuestion): boolean {
  if (question.type === 'text') return (question.acceptedAnswers ?? []).some((a) => typeof a === 'string' && a.trim() !== '');
  if (question.type === 'numeric') return typeof question.numericAnswer === 'number' && Number.isFinite(question.numericAnswer);
  const optionIds = new Set(question.options.map((o) => o.id));
  const correct = correctOptionIds(question);
  return correct.length > 0 && correct.every((id) => optionIds.has(id));
}
