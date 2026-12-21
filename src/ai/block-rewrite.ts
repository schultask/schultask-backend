import { sanitizeLessonHtml } from './sanitize-html';
import { escape, markdownToHtml, str } from './lesson-blocks';
import { QUESTION_INSTRUCTIONS, QUESTION_SCHEMA, toQuestions } from './questions';

// How one lesson block is written again on its own. Each spec names the JSON the model fills in,
// says what the block is for, and turns the answer back into the content the block stores.
type Json = Record<string, unknown>;
export type RewriteSpec = { name: string; schema: Record<string, unknown>; task: string; build: (raw: Json, current: Json) => Json | null };

const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const strings = { type: 'string' };
const list = (properties: Record<string, unknown>) => ({ type: 'array', items: object(properties) });
const rows = (value: unknown): Json[] => (Array.isArray(value) ? (value as Json[]) : []);

export function rewriteSpec(type: string, current: Json): RewriteSpec | null {
  if (type === 'text') {
    switch (current.variant) {
      case 'callout':
        return {
          name: 'callout',
          schema: object({ text: strings }),
          task: 'A one-sentence goal that starts with what the learner can do afterwards.',
          build: (raw) => (str(raw.text, 300) ? { ...current, body: str(raw.text, 300) } : null),
        };
      case 'example':
        return {
          name: 'example',
          schema: object({ title: strings, text: strings }),
          task: 'A worked example: a short title and a plain text walk through of 3 to 5 sentences.',
          build: (raw) => (str(raw.text, 1200) ? { ...current, title: str(raw.title, 120) || 'Example', body: str(raw.text, 1200) } : null),
        };
      case 'self_check':
        return {
          name: 'self_check',
          schema: object({ prompt: strings, answer: strings }),
          task: 'One question the learner answers from memory, and the short correct answer.',
          build: (raw) => (str(raw.prompt, 500) && str(raw.answer, 800) ? { ...current, prompt: str(raw.prompt, 500), answer: str(raw.answer, 800) } : null),
        };
      case 'cards':
      case 'steps':
        return null;
      case 'statement':
        return {
          name: 'statement',
          schema: object({ text: strings }),
          task: 'The one idea to remember from this lesson, as one short sentence of at most 20 words.',
          build: (raw) => (str(raw.text, 200) ? { ...current, body: `<p>${escape(str(raw.text, 200))}</p>` } : null),
        };
      default:
        if (typeof current.heading === 'string') {
          return {
            name: 'section',
            schema: object({ heading: strings, bodyHtml: strings }),
            task: 'One small part of the lesson with a short heading that names one idea, and 50 to 90 words of HTML (only p, ul, li, strong, em). Key terms in strong.',
            build: (raw) => {
              const heading = str(raw.heading, 120);
              const body = sanitizeLessonHtml(markdownToHtml(typeof raw.bodyHtml === 'string' ? raw.bodyHtml : ''));
              return heading && body ? { ...current, heading, body: `<h3>${escape(heading)}</h3>${body}` } : null;
            },
          };
        }
        return {
          name: 'intro',
          schema: object({ text: strings }),
          task: 'Two or three plain sentences with a realistic workplace situation that shows why this matters.',
          build: (raw) => (str(raw.text, 700) ? { ...current, body: `<p>${escape(str(raw.text, 700))}</p>` } : null),
        };
    }
  }
  if (type === 'interactive') {
    switch (current.kind) {
      case 'accordion':
        return {
          name: 'accordion',
          schema: object({ items: list({ title: strings, body: strings }) }),
          task: 'An accordion of 3 to 5 items. Each has a short title and a short plain text body. Good for categories, types, roles or myth versus fact.',
          build: (raw) => {
            const items = rows(raw.items).map((i) => ({ title: str(i.title, 200), body: str(i.body, 1000) })).filter((i) => i.title && i.body).slice(0, 8);
            return items.length >= 2 ? { ...current, items } : null;
          },
        };
      case 'timeline':
        return {
          name: 'timeline',
          schema: object({ events: list({ date: strings, title: strings, body: strings }) }),
          task: 'A timeline of 3 to 6 steps. date is a step number or a time. Each has a title and a short plain text body.',
          build: (raw) => {
            const events = rows(raw.events).map((e, n) => ({ date: str(e.date, 40) || String(n + 1), title: str(e.title, 200), body: str(e.body, 1000) })).filter((e) => e.title && e.body).slice(0, 8);
            return events.length >= 2 ? { ...current, events } : null;
          },
        };
      case 'flashcards':
        return {
          name: 'flashcards',
          schema: object({ cards: list({ front: strings, back: strings }) }),
          task: '3 to 6 flashcards. front is a term and back is its meaning in one sentence.',
          build: (raw) => {
            const cards = rows(raw.cards).map((c) => ({ front: str(c.front, 200), back: str(c.back, 600) })).filter((c) => c.front && c.back).slice(0, 8);
            return cards.length >= 2 ? { ...current, cards } : null;
          },
        };
      default:
        return null;
    }
  }
  if (type === 'quiz' || type === 'practice') {
    const count = Math.min(Math.max(rows(current.questions).length, 3), 8);
    return {
      name: 'quiz',
      schema: object({ questions: { type: 'array', items: QUESTION_SCHEMA } }),
      task: `Exactly ${count} ${type === 'practice' ? 'practice' : 'quiz'} questions. ${QUESTION_INSTRUCTIONS}`,
      build: (raw) => {
        const questions = toQuestions(raw.questions, count);
        return questions.length > 0 ? { ...current, questions } : null;
      },
    };
  }
  return null;
}
