import { randomUUID } from 'crypto';

// Quiz questions as the model writes them, and the conversion to what the quiz block stores.
// One flat shape covers every kind, because the strict JSON schema of the model API needs every
// field present. Which fields count depends on `type`. Grading is in assignments/grading.ts.
export type DraftQuestion = {
  type: 'single' | 'multiple' | 'fill_blank' | 'match' | 'order' | 'mark_words';
  prompt: string;
  options: string[];
  correct: number[];
  pairs: { left: string; right: string }[];
  answers: string[];
  explanation: string;
  topic: string;
};

export const QUESTION_SCHEMA = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: ['single', 'multiple', 'fill_blank', 'match', 'order', 'mark_words'] },
    prompt: { type: 'string' },
    options: { type: 'array', items: { type: 'string' } },
    correct: { type: 'array', items: { type: 'integer' } },
    pairs: { type: 'array', items: { type: 'object', properties: { left: { type: 'string' }, right: { type: 'string' } }, required: ['left', 'right'], additionalProperties: false } },
    answers: { type: 'array', items: { type: 'string' } },
    explanation: { type: 'string' },
    topic: { type: 'string' },
  },
  required: ['type', 'prompt', 'options', 'correct', 'pairs', 'answers', 'explanation', 'topic'],
  additionalProperties: false,
} as const;

export const QUESTION_INSTRUCTIONS =
  'Mix the question types, the way a good teacher varies practice. Use at least three different types when there are four or more questions. ' +
  'single: 2 to 4 options, correct holds the one right index (counting from 0). ' +
  'multiple: 3 to 5 options, correct holds every right index (two or more). ' +
  'fill_blank: the prompt is one sentence with ___ (three underscores) for each gap, answers holds the one right word or number for each gap in order, options, correct and pairs are empty. ' +
  'match: 3 or 4 pairs, left is a term and right is its meaning, each right is different, options and correct are empty. ' +
  'order: 3 to 5 steps listed in the right order in options, the prompt asks to put them in order, correct is empty. ' +
  'mark_words: the prompt names what to mark (for example "Mark the risks"), options are the words of one short sentence in reading order, correct holds the indexes of the words to mark. ' +
  'Unused fields stay empty ([]). Every question has a one-sentence explanation and a short topic. Plain text only, no Markdown.';

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const strings = (value: unknown, max: number) => (Array.isArray(value) ? value.map((v) => text(v, max)).filter(Boolean) : []);
const indexes = (value: unknown, size: number) => [...new Set((Array.isArray(value) ? value : []).filter((i): i is number => Number.isInteger(i) && i >= 0 && i < size))];
const choice = (texts: string[]) => texts.map((t) => ({ id: randomUUID(), text: t }));

// The stored question for one drafted one, or null when it does not hold together.
function toQuestion(raw: DraftQuestion, number: number): Record<string, unknown> | null {
  const prompt = text(raw?.prompt, 500);
  if (!prompt) return null;
  const base = { id: `q_${number}`, topic: text(raw.topic, 80) || 'General', prompt, explanation: text(raw.explanation, 400) };
  const options = strings(raw.options, 200);
  switch (raw.type) {
    case 'single': {
      const right = indexes(raw.correct, options.length);
      if (options.length < 2 || right.length !== 1) return null;
      const list = options.map((t, i) => ({ id: String.fromCharCode(97 + i), text: t }));
      return { ...base, type: 'single', options: list, correctOptionId: list[right[0]].id };
    }
    case 'multiple':
    case 'mark_words': {
      const right = indexes(raw.correct, options.length);
      if (options.length < 3 || right.length < 1 || (raw.type === 'multiple' && right.length < 2) || right.length === options.length) return null;
      const list = options.map((t, i) => ({ id: String.fromCharCode(97 + i), text: t }));
      return { ...base, type: 'multiple', ...(raw.type === 'mark_words' ? { style: 'words' } : {}), options: list, correctOptionIds: right.map((i) => list[i].id) };
    }
    case 'fill_blank': {
      const answers = strings(raw.answers, 100);
      const gaps = prompt.split('___').length - 1;
      if (gaps < 1 || gaps !== answers.length) return null;
      return { ...base, type: 'fill_blank', options: [], blanks: answers.map((a) => [a]) };
    }
    case 'match': {
      const pairs = (Array.isArray(raw.pairs) ? raw.pairs : []).map((p) => ({ left: text(p?.left, 200), right: text(p?.right, 200) })).filter((p) => p.left && p.right).slice(0, 6);
      if (pairs.length < 2 || new Set(pairs.map((p) => p.right)).size !== pairs.length) return null;
      const rights = choice(pairs.map((p) => p.right));
      return { ...base, type: 'match', options: rights, pairs: pairs.map((p, i) => ({ id: randomUUID(), left: p.left, correctOptionId: rights[i].id })) };
    }
    case 'order': {
      if (options.length < 3 || options.length > 6) return null;
      return { ...base, type: 'order', options: choice(options) };
    }
    default:
      return null;
  }
}

// One drafted question, or null when it does not hold together. `number` only builds its id.
export const toQuestionOrNull = toQuestion;

export function toQuestions(raw: unknown, limit: number): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const question = toQuestion(item as DraftQuestion, out.length + 1);
    if (question) out.push(question);
    if (out.length === limit) break;
  }
  return out;
}

// What the AI_STUB mode returns, one question of each kind.
export function stubQuestions(count: number): DraftQuestion[] {
  const empty = { options: [], correct: [], pairs: [], answers: [], explanation: 'Because.', topic: 'General' };
  const kinds: DraftQuestion[] = [
    { ...empty, type: 'single', prompt: 'Question?', options: ['Yes', 'No'], correct: [0] },
    { ...empty, type: 'fill_blank', prompt: 'The answer is ___.', answers: ['yes'] },
    { ...empty, type: 'order', prompt: 'Put the steps in order.', options: ['First', 'Second', 'Third'] },
    { ...empty, type: 'match', prompt: 'Match the terms.', pairs: [{ left: 'A', right: 'One' }, { left: 'B', right: 'Two' }] },
    { ...empty, type: 'mark_words', prompt: 'Mark the verbs.', options: ['The', 'dog', 'runs'], correct: [2] },
  ];
  return Array.from({ length: count }, (_, i) => kinds[i % kinds.length]);
}
