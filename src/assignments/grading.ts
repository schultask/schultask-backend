// Scoring of one quiz question on the server. The answer key never leaves it.
//
// Question types:
//   single (also when `type` is absent) and multiple: the learner picks option ids.
//   true/false is a single question with two options, so it needs nothing here.
//   text: a typed answer, correct when it equals one of `acceptedAnswers` (capitals and extra
//         spaces ignored).
//   numeric: a typed number, correct when it is within `tolerance` of `numericAnswer`
//         (a comma is accepted as the decimal mark).
//   fill_blank: the prompt holds one `___` per gap and `blanks[i]` lists the answers that fit gap i.
//         The learner types each gap, or picks from a word bank when `wordBank` is set. The answer is
//         a list with one entry per gap.
//   match: `pairs` link a left text to one of the `options` (the right texts). The answer is the
//         chosen option id for each pair, in pair order. All must be right.
//   order: `options` are stored in the right order. The answer is the option ids in the learner's order.
//   hotspot: `imageBlockId` names an image block of the same lesson and `regions` are rectangles on it
//         (percent of its width and height). The answer is the click as "x,y" in the same percents.
//   survey, essay, personality: not graded. They collect an opinion, a text or an outcome and are left
//         out of the score (see isGraded). Each personality option carries the `outcome` it counts towards.
//   Marking words in a sentence is a "multiple" question whose options are the words (`style: 'words'`).
export type GradedQuestion = {
  type?: 'single' | 'multiple' | 'text' | 'numeric' | 'fill_blank' | 'match' | 'order' | 'hotspot' | 'survey' | 'essay' | 'personality';
  imageBlockId?: string;
  regions?: { x: number; y: number; w: number; h: number }[];
  prompt?: string;
  style?: 'words';
  blanks?: string[][];
  wordBank?: boolean;
  distractors?: string[];
  pairs?: { id: string; left: string; correctOptionId?: string }[];
  options: { id: string; text: string; outcome?: string }[];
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

export const BLANK = '___';
const blankCount = (prompt: string | undefined) => (prompt ?? '').split(BLANK).length - 1;

// A list answer (one entry per gap, pair or position), or null when it is not one.
const asList = (answer: Answer | undefined) =>
  Array.isArray(answer) && answer.length <= 50 && answer.every((a) => typeof a === 'string' && a.length <= MAX_ANSWER_CHARS) ? answer : null;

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
    case 'fill_blank': {
      const given = asList(answer);
      const blanks = question.blanks ?? [];
      return !!given && blanks.length > 0 && given.length === blanks.length && blanks.every((accepted, i) => normalizeText(given[i]) !== '' && accepted.some((a) => normalizeText(a) === normalizeText(given[i])));
    }
    case 'match': {
      const given = asList(answer);
      const pairs = question.pairs ?? [];
      return !!given && pairs.length > 0 && given.length === pairs.length && pairs.every((p, i) => !!p.correctOptionId && given[i] === p.correctOptionId);
    }
    case 'hotspot': {
      const point = parsePoint(answer);
      return !!point && (question.regions ?? []).some((r) => point.x >= r.x && point.x <= r.x + r.w && point.y >= r.y && point.y <= r.y + r.h);
    }
    case 'survey':
    case 'essay':
    case 'personality':
      return false;
    case 'order': {
      const given = asList(answer);
      return !!given && question.options.length > 1 && given.length === question.options.length && question.options.every((o, i) => given[i] === o.id);
    }
    default:
      return typeof answer === 'string' && answer === question.correctOptionId;
  }
}

const COMPOUND = ['fill_blank', 'match', 'order', 'hotspot', 'survey', 'essay', 'personality'];

// Opinion, text and outcome questions have no right answer, so they never count towards the score.
export const isGraded = (question: GradedQuestion) => !['survey', 'essay', 'personality'].includes(question.type ?? '');

const MAX_ESSAY_CHARS = 2000;

// What to keep of an ungraded answer: the option ids or the text, trimmed to a safe size.
export function recordedAnswer(question: GradedQuestion, answer: Answer | undefined): string | null {
  if (typeof answer !== 'string') return null;
  if (question.type === 'essay') return answer.trim().slice(0, MAX_ESSAY_CHARS) || null;
  return question.options.some((o) => o.id === answer) ? answer : null;
}

// The outcome most personality answers point to (the first one reached wins a tie), or null.
export function personalityOutcome(questions: (GradedQuestion & { id: string })[], answers: Record<string, Answer | undefined>): string | null {
  const counts = new Map<string, number>();
  for (const q of questions) {
    if (q.type !== 'personality') continue;
    const outcome = q.options.find((o) => o.id === answers[q.id])?.outcome?.trim();
    if (outcome) counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [outcome, count] of counts) if (best === null || count > (counts.get(best) ?? 0)) best = outcome;
  return best;
}

function parsePoint(answer: Answer | undefined): { x: number; y: number } | null {
  const text = asText(answer);
  const match = text && /^(\d{1,3}(?:\.\d+)?),(\d{1,3}(?:\.\d+)?)$/.exec(text);
  if (!match) return null;
  const [x, y] = [Number(match[1]), Number(match[2])];
  return x <= 100 && y <= 100 ? { x, y } : null;
}

// The question as the learner receives it. The key is removed, and anything whose order would give
// the key away is put in an order that does not (by id, so it is the same for every learner and
// every request). Everything the learner needs to draw the question is here and nothing else.
export function learnerQuestion(q: GradedQuestion & { id: string }) {
  const byId = <T extends { id: string }>(list: T[]) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1));
  const base = { id: q.id, prompt: q.prompt ?? '', type: q.type, style: q.style };
  if (q.type === 'hotspot') return { ...base, options: [], imageBlockId: q.imageBlockId };
  if (q.type === 'personality') return { ...base, options: q.options.map((o) => ({ id: o.id, text: o.text })) };
  if (q.type === 'order') {
    let shuffled = byId(q.options);
    // Never show the right order: rotate by one if the id order happens to match it.
    if (shuffled.length > 1 && shuffled.every((o, i) => o.id === q.options[i].id)) shuffled = [...shuffled.slice(1), shuffled[0]];
    return { ...base, options: shuffled };
  }
  if (q.type === 'match') return { ...base, options: byId(q.options), pairs: (q.pairs ?? []).map((p) => ({ id: p.id, left: p.left })) };
  if (q.type === 'fill_blank') {
    const bank = q.wordBank
      ? [...new Set([...(q.blanks ?? []).map((a) => a[0]).filter(Boolean), ...(q.distractors ?? [])])].sort((a, b) => a.localeCompare(b, 'de'))
      : undefined;
    return { ...base, options: [], blankCount: blankCount(q.prompt), wordBank: bank };
  }
  return { ...base, options: q.options };
}

// The right option ids, for choice questions. Typed questions have none.
export function correctOptionIds(question: GradedQuestion): string[] {
  if (question.type === 'text' || question.type === 'numeric' || COMPOUND.includes(question.type ?? '')) return [];
  return question.type === 'multiple' ? (question.correctOptionIds ?? []) : question.correctOptionId ? [question.correctOptionId] : [];
}

// The right answer as text, for the review after a submission.
export function correctAnswerText(question: GradedQuestion): string[] {
  if (question.type === 'text') return (question.acceptedAnswers ?? []).slice(0, 1);
  if (question.type === 'hotspot') return ['The marked area of the picture'];
  if (!isGraded(question)) return [];
  if (question.type === 'fill_blank') return (question.blanks ?? []).map((a) => a[0] ?? '');
  if (question.type === 'match') return (question.pairs ?? []).map((p) => `${p.left} → ${question.options.find((o) => o.id === p.correctOptionId)?.text ?? ''}`);
  if (question.type === 'order') return question.options.map((o) => o.text);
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
  if (question.type === 'hotspot') return parsePoint(given) ? ['Your click'] : [];
  if (!isGraded(question)) return [];
  if (question.type === 'fill_blank') return asList(given)?.map((g) => g.trim()) ?? [];
  if (question.type === 'match') {
    const list = asList(given);
    return list ? (question.pairs ?? []).map((p, i) => `${p.left} → ${question.options.find((o) => o.id === list[i])?.text ?? '(none)'}`) : [];
  }
  const ids = Array.isArray(given) ? given : given ? [given] : [];
  return ids.map((id) => question.options.find((o) => o.id === id)?.text).filter((t): t is string => !!t);
}

// Whether the author gave a usable answer key. Publishing is blocked for a question without one.
export function hasAnswerKey(question: GradedQuestion): boolean {
  if (question.type === 'text') return (question.acceptedAnswers ?? []).some((a) => typeof a === 'string' && a.trim() !== '');
  if (question.type === 'numeric') return typeof question.numericAnswer === 'number' && Number.isFinite(question.numericAnswer);
  const optionIds = new Set(question.options.map((o) => o.id));
  if (question.type === 'hotspot') {
    return !!question.imageBlockId && (question.regions ?? []).length > 0 && (question.regions ?? []).every((r) => [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 0 && r.h > 0 && r.x >= 0 && r.y >= 0 && r.x + r.w <= 100 && r.y + r.h <= 100);
  }
  if (question.type === 'survey') return question.options.length > 1 && question.options.every((o) => o.text.trim() !== '');
  if (question.type === 'essay') return true;
  if (question.type === 'personality') return question.options.length > 1 && question.options.every((o) => o.text.trim() !== '' && !!o.outcome?.trim());
  if (question.type === 'fill_blank') {
    const blanks = question.blanks ?? [];
    return blanks.length > 0 && blanks.length === blankCount(question.prompt) && blanks.every((a) => a.some((x) => typeof x === 'string' && x.trim() !== ''));
  }
  if (question.type === 'match') {
    const pairs = question.pairs ?? [];
    return pairs.length > 0 && pairs.every((p) => p.left.trim() !== '' && !!p.correctOptionId && optionIds.has(p.correctOptionId));
  }
  if (question.type === 'order') return question.options.length > 1 && question.options.every((o) => o.text.trim() !== '');
  const correct = correctOptionIds(question);
  return correct.length > 0 && correct.every((id) => optionIds.has(id));
}

// The feedback a learner gets right after answering one question: whether it was right, the right answer
// and the explanation. A quiz shows it once the learner has passed or used every attempt, a practice block at once.
export function answerFeedback(question: GradedQuestion & { id: string; explanation?: string }, answer: Answer | undefined) {
  return {
    questionId: question.id,
    correct: isQuestionCorrect(question, answer),
    correctOptionIds: correctOptionIds(question),
    correctAnswerText: correctAnswerText(question),
    // Where the right area is, for a hotspot question, so the learner can see it after answering.
    ...(question.type === 'hotspot' ? { regions: question.regions } : {}),
    explanation: question.explanation ?? '',
  };
}
