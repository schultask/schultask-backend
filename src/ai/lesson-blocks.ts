import { sanitizeLessonHtml } from './sanitize-html';
import { findCitation, type SourceDoc } from './citations';
import { PLACEHOLDER_RATIOS } from '../courses/block-content';
import { lessonDesignChecks } from '../courses/quality-checks';
import { QUESTION_INSTRUCTIONS, QUESTION_SCHEMA, toQuestions, type DraftQuestion } from './questions';

// What the model writes for one lesson. The shape follows how people learn, not how a page reads:
// a goal first, a short scene, small chunks with one idea each, a worked example, a question to
// answer from memory, and the points to keep (Gagné's events, Merrill's first principles, and
// Mayer's segmenting and signaling). Each part becomes its own block, so the player can show every
// part in its own style and the "On this page" list can jump between them.
export type StructuredLesson = {
  // The blueprint. The model writes it first and the parts below follow it. It is never shown or saved.
  plan?: { ideas: string[]; activity: string };
  goal: string;
  scenario: string;
  statement?: string;
  practiceStory?: string;
  steps?: { title: string; body: string }[];
  chunks: { heading: string; bodyHtml: string; sourceQuote?: string }[];
  example: { title: string; text: string };
  selfCheck: { prompt: string; answer: string };
  takeaways: string[];
  terms: { front: string; back: string }[];
  practice?: DraftQuestion[];
  images?: { position: number; ratio: string; brief: string; caption: string }[];
  explore?: { kind: 'accordion' | 'timeline' | 'none'; items: { title: string; body: string; date: string }[] };
  estimatedMinutes: number;
};

export type BlockDraft = { type: 'text' | 'interactive' | 'practice' | 'image'; contentJson: Record<string, unknown> };

// Models sometimes write Markdown even when told not to. Plain fields lose the marks, html fields turn **bold** into <strong>.
export const unmark = (text: string) => text.replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/__([^_\n]+)__/g, '$1').replace(/^#{1,6}\s+/gm, '');
export const markdownToHtml = (html: string) => html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/^#{1,6}\s+/gm, '');
export const str = (value: unknown, max: number) => (typeof value === 'string' ? unmark(plain(value)).slice(0, max) : '');
const plain = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
export const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const LESSON_SCHEMA = {
  type: 'object',
  properties: {
    plan: { type: 'object', properties: { ideas: { type: 'array', items: { type: 'string' } }, activity: { type: 'string' } }, required: ['ideas', 'activity'], additionalProperties: false },
    goal: { type: 'string' },
    scenario: { type: 'string' },
    statement: { type: 'string' },
    practiceStory: { type: 'string' },
    steps: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } }, required: ['title', 'body'], additionalProperties: false } },
    chunks: {
      type: 'array',
      items: { type: 'object', properties: { heading: { type: 'string' }, bodyHtml: { type: 'string' }, sourceQuote: { type: 'string' } }, required: ['heading', 'bodyHtml', 'sourceQuote'], additionalProperties: false },
    },
    example: { type: 'object', properties: { title: { type: 'string' }, text: { type: 'string' } }, required: ['title', 'text'], additionalProperties: false },
    selfCheck: { type: 'object', properties: { prompt: { type: 'string' }, answer: { type: 'string' } }, required: ['prompt', 'answer'], additionalProperties: false },
    takeaways: { type: 'array', items: { type: 'string' } },
    terms: {
      type: 'array',
      items: { type: 'object', properties: { front: { type: 'string' }, back: { type: 'string' } }, required: ['front', 'back'], additionalProperties: false },
    },
    images: {
      type: 'array',
      items: {
        type: 'object',
        properties: { position: { type: 'integer' }, ratio: { type: 'string', enum: [...PLACEHOLDER_RATIOS] }, brief: { type: 'string' }, caption: { type: 'string' } },
        required: ['position', 'ratio', 'brief', 'caption'],
        additionalProperties: false,
      },
    },
    practice: { type: 'array', items: QUESTION_SCHEMA },
    explore: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['accordion', 'timeline', 'none'] },
        items: {
          type: 'array',
          items: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' }, date: { type: 'string' } }, required: ['title', 'body', 'date'], additionalProperties: false },
        },
      },
      required: ['kind', 'items'],
      additionalProperties: false,
    },
    estimatedMinutes: { type: 'integer' },
  },
  required: ['plan', 'goal', 'scenario', 'statement', 'practiceStory', 'steps', 'chunks', 'example', 'selfCheck', 'takeaways', 'terms', 'images', 'practice', 'explore', 'estimatedMinutes'],
  additionalProperties: false,
} as const;

export const LESSON_INSTRUCTIONS =
  'Plan before you write. plan.ideas: the three things the learner must be able to say afterwards, one short sentence each. plan.activity: what the learner does to practise them, in one sentence. ' +
  'Then write the lesson in this order, and let it follow the plan: each of the three chunks teaches one idea of the plan in that order, and the practice questions test those ideas. ' +
  'goal: one sentence that starts with what the learner can do afterwards. ' +
  'scenario: two or three plain sentences with a realistic workplace situation that shows why this matters (no HTML). ' +
  'statement: the one idea to remember from this lesson, as one short sentence of at most 20 words. It is shown in large type, so write it in normal sentence case, never in capitals. ' +
  'steps: three to six short steps only when the lesson teaches a procedure the learner follows in order, each with a title of a few words and one plain sentence. Otherwise an empty list. ' +
  'chunks: three small parts, each with a short heading that names one idea, and 50 to 90 words of HTML (use only p, ul, li, strong, em). Put the key terms in strong. Use a list when there are steps or items. ' +
  'sourceQuote: only when source material is given, one sentence copied word for word from it that backs this chunk. If nothing in the source backs the chunk, leave it empty. Never make up a quote. Without source material it is always empty. ' +
  'example: a worked example with a short title and a plain text walk through of 3 to 5 sentences. ' +
  'selfCheck: one question the learner answers from memory, and the short correct answer. ' +
  'takeaways: three short points to remember. ' +
  'images: one to three picture ideas that help this lesson, because a lesson with only text is hard to follow. position 0 is a wide banner at the top of the lesson (ratio 16:9). Position 1 to 3 puts the picture beside that numbered part, so use a small picture (4:3 or 1:1). brief is one plain sentence on what the picture shows, with no text inside the picture and no real people. caption is one short line the learner reads. The author adds the real pictures later. ' +
  'practiceStory: two or three plain sentences about a named person at work who faces a choice, so the first practice question reads as what that person should do. Name the person. Do not give the answer away. ' +
  'practice: exactly two questions that check what the three parts taught, not the scenario or the example. ' + QUESTION_INSTRUCTIONS + ' ' +
  'explore: something the learner opens and clicks through, so the lesson is not only reading. Use kind accordion (3 to 5 items, each a title and a short plain text body, date empty) for categories, types, roles or myth versus fact. Use kind timeline (3 to 6 items, date is a step number or a time, with a title and a short body) for a process or a sequence in time. Use none (empty items) only when neither fits. ' +
  'terms: 3 to 6 term and meaning pairs only when the lesson introduces new vocabulary, otherwise an empty list. ' +
  'Do not use Markdown anywhere, no asterisks and no # signs. Plain text fields hold plain text only. ' +
  'No filler, no repeated sentences, and nothing that is not in the source or the course topic. estimatedMinutes is the reading time.';

// The blocks of one lesson, in the order the learner meets them.
// The statement is shown in large type, so it must not arrive in capitals or start in lower case.
export function sentenceCase(text: string): string {
  const base = text.length > 3 && text === text.toUpperCase() && text !== text.toLowerCase() ? text.toLowerCase() : text;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function lessonBlocks(lesson: StructuredLesson, docs: SourceDoc[] = []): BlockDraft[] {
  const chunks = (Array.isArray(lesson.chunks) ? lesson.chunks : []).slice(0, 5).flatMap((chunk) => {
    const heading = str(chunk?.heading, 120);
    const body = sanitizeLessonHtml(markdownToHtml(typeof chunk?.bodyHtml === 'string' ? chunk.bodyHtml : ''));
    // With a source document every part is either backed by a real quote or marked as not backed.
    const citation = docs.length > 0 ? findCitation(chunk?.sourceQuote, docs) : null;
    const sourced = docs.length === 0 ? {} : citation ? { source: citation } : { unsourced: true };
    return heading && body ? [{ heading, body, sourced }] : [];
  });
  if (chunks.length === 0) throw new Error('The AI returned an empty lesson');

  const blocks: BlockDraft[] = [];
  const goal = str(lesson.goal, 300);
  if (goal) blocks.push({ type: 'text', contentJson: { variant: 'callout', label: 'You will learn', body: goal } });
  const scenario = str(lesson.scenario, 700);
  if (scenario) blocks.push({ type: 'text', contentJson: { body: `<p>${escape(scenario)}</p>` } });
  const statement = sentenceCase(str(lesson.statement, 200));
  if (statement) blocks.push({ type: 'text', contentJson: { variant: 'statement', body: `<p>${escape(statement)}</p>` } });
  const pictures = (Array.isArray(lesson.images) ? lesson.images : []).slice(0, 3).flatMap((p) => {
    const brief = str(p?.brief, 300);
    const ratio = (PLACEHOLDER_RATIOS as readonly string[]).includes(String(p?.ratio)) ? String(p.ratio) : '16:9';
    const position = Number.isInteger(p?.position) ? Math.min(Math.max(p.position, 0), chunks.length) : 0;
    return brief ? [{ position, block: { type: 'image' as const, contentJson: { placeholder: { ratio, brief }, ...(position === 0 ? { role: 'hero' } : { layout: position % 2 === 1 ? 'left' : 'right' }), alt: brief, caption: str(p?.caption, 200), size: position === 0 ? 'full' : 'medium', align: 'center' } } }] : [];
  });
  const picturesAt = (position: number) => pictures.filter((p) => p.position === position).map((p) => p.block);
  blocks.unshift(...picturesAt(0));
  chunks.forEach(({ heading, body, sourced }, i) => {
    // A side picture comes first, so the lesson reads picture and text, then text and picture, in turn.
    blocks.push(...picturesAt(i + 1), { type: 'text', contentJson: { heading, body: `<h3>${escape(heading)}</h3>${body}`, ...sourced } });
  });

  const steps = (Array.isArray(lesson.steps) ? lesson.steps : []).slice(0, 6).map((s) => ({ title: str(s?.title, 80), body: str(s?.body, 300) })).filter((s) => s.title && s.body);
  if (steps.length >= 3) blocks.push({ type: 'text', contentJson: { variant: 'steps', items: steps } });

  const practice = toQuestions(lesson.practice, 3);
  const story = str(lesson.practiceStory, 700);
  if (practice.length > 0) blocks.push({ type: 'practice', contentJson: { ...(story ? { scenario: story } : {}), questions: practice } });

  const explore = lesson.explore;
  const entries = (Array.isArray(explore?.items) ? explore.items : []).slice(0, 8).map((i) => ({ title: str(i?.title, 200), body: str(i?.body, 1000), date: str(i?.date, 40) })).filter((i) => i.title && i.body);
  if (explore?.kind === 'accordion' && entries.length >= 2) {
    blocks.push({ type: 'interactive', contentJson: { kind: 'accordion', items: entries.map(({ title, body }) => ({ title, body })) } });
  } else if (explore?.kind === 'timeline' && entries.length >= 2) {
    blocks.push({ type: 'interactive', contentJson: { kind: 'timeline', events: entries.map((e, i) => ({ ...e, date: e.date || String(i + 1) })) } });
  }

  const example = { title: str(lesson.example?.title, 120), text: str(lesson.example?.text, 1200) };
  if (example.text) blocks.push({ type: 'text', contentJson: { variant: 'example', title: example.title || 'Example', body: example.text } });

  const cards = (Array.isArray(lesson.terms) ? lesson.terms : []).slice(0, 8).flatMap((t) => {
    const front = str(t?.front, 200);
    const back = str(t?.back, 600);
    return front && back ? [{ front, back }] : [];
  });
  if (cards.length >= 2) blocks.push({ type: 'interactive', contentJson: { kind: 'flashcards', cards } });

  const check = { prompt: str(lesson.selfCheck?.prompt, 500), answer: str(lesson.selfCheck?.answer, 800) };
  if (check.prompt && check.answer) blocks.push({ type: 'text', contentJson: { variant: 'self_check', heading: 'Check yourself', ...check } });

  const points = (Array.isArray(lesson.takeaways) ? lesson.takeaways : []).slice(0, 5).map((t) => str(t, 250)).filter(Boolean);
  if (points.length > 0) {
    blocks.push({ type: 'text', contentJson: { heading: 'Key points', body: `<h3>Key points</h3><ul>${points.map((p) => `<li>${escape(p)}</li>`).join('')}</ul>` } });
  }
  return blocks;
}

// The lesson as plain text, for the final quiz to be written from.
export function lessonText(blocks: BlockDraft[]): string {
  return blocks
    .map((b) => {
      const json = b.contentJson as Record<string, unknown>;
      if (b.type === 'text') return plain(String(json.body ?? '') + ' ' + String(json.prompt ?? '') + ' ' + String(json.answer ?? ''));
      const rows = (json.items ?? json.events ?? []) as { title: string; body: string }[];
      return rows.map((r) => `${r.title}. ${r.body}`).join(' ');
    })
    .filter(Boolean)
    .join(' ');
}

// The same lesson as one HTML body, for the editor's "write this lesson" action that fills a single text block.
export function lessonAsHtml(blocks: BlockDraft[]): string {
  return blocks
    .flatMap((b) => {
      if (b.type !== 'text') return [];
      const json = b.contentJson as Record<string, string>;
      if (json.variant === 'callout') return [`<blockquote><strong>${escape(json.label ?? '')}</strong> ${escape(json.body ?? '')}</blockquote>`];
      if (json.variant === 'statement' || json.variant === 'quote') return [json.body ?? ''];
      if (json.variant === 'steps') return [`<ol>${(b.contentJson.items as { title: string; body: string }[]).map((s) => `<li><strong>${escape(s.title)}</strong> ${escape(s.body)}</li>`).join('')}</ol>`];
      if (json.variant === 'example') return [`<h3>${escape(json.title ?? 'Example')}</h3><p>${escape(json.body ?? '')}</p>`];
      if (json.variant === 'self_check') return [`<h3>${escape(json.heading ?? 'Check yourself')}</h3><p>${escape(json.prompt ?? '')}</p><p><em>${escape(json.answer ?? '')}</em></p>`];
      return [json.body ?? ''];
    })
    .join('');
}

// What is wrong with a lesson the model just wrote, in words the model can act on. It checks the parts the prompt
// asks for, and reuses the lesson design checks the author sees (goal box, something to do), so one rule serves both.
const WORDS_PER_CHUNK = { min: 30, max: 150 };

export function draftProblems(title: string, lesson: StructuredLesson, blocks: BlockDraft[]): string[] {
  const out: string[] = [];
  const parts = blocks.filter((b) => b.type === 'text' && ('source' in b.contentJson || 'unsourced' in b.contentJson));
  const unbacked = parts.filter((b) => 'unsourced' in b.contentJson).length;
  if (parts.length > 0 && unbacked * 3 > parts.length) out.push(`${unbacked} of ${parts.length} chunks have no sourceQuote that appears word for word in the source material. Copy a real sentence, or write the chunk only from what the source says.`);
  const chunks = (Array.isArray(lesson.chunks) ? lesson.chunks : []).filter((c) => str(c?.heading, 120) && typeof c?.bodyHtml === 'string');
  if (chunks.length < 3) out.push(`Write three chunks. You wrote ${chunks.length}.`);
  chunks.forEach((c) => {
    const n = plain(c.bodyHtml).split(/\s+/).filter(Boolean).length;
    if (n < WORDS_PER_CHUNK.min || n > WORDS_PER_CHUNK.max) out.push(`The chunk "${str(c.heading, 60)}" has ${n} words. Write 50 to 90.`);
  });
  if (!str(lesson.statement, 200)) out.push('Write the statement, the one idea to remember.');
  const questions = blocks.filter((b) => b.type === 'practice').flatMap((b) => (b.contentJson.questions as unknown[]) ?? []);
  if (questions.length < 2) out.push(`Write two practice questions. ${questions.length} were usable.`);
  const design = lessonDesignChecks({ id: 'draft', title, blocks: blocks.map((b, i) => ({ ...b, sortOrder: i, contentKey: null })) });
  design.filter((c) => /^chk_(goal|active)_/.test(c.id)).forEach((c) => out.push(c.message.replace(`Lesson "${title}" `, 'The lesson ')));
  return out;
}

// Writes a lesson and, when it breaks its own rules, asks once more with the problems named. The better of the
// two drafts is kept, so a retry can never leave the author worse off. A failed call is not retried here.
export async function draftLesson(title: string, write: (fixes: string[]) => Promise<StructuredLesson>, docs: SourceDoc[] = []): Promise<{ lesson: StructuredLesson; blocks: BlockDraft[] }> {
  const attempt = async (fixes: string[]) => {
    const lesson = await write(fixes);
    try {
      const blocks = lessonBlocks(lesson, docs);
      return { lesson, blocks, problems: draftProblems(title, lesson, blocks), error: null as Error | null };
    } catch (error) {
      return { lesson, blocks: [] as BlockDraft[], problems: ['The lesson had no usable parts. Write all of them.'], error: error as Error };
    }
  };
  const first = await attempt([]);
  if (first.problems.length === 0) return first;
  const second = await attempt(first.problems);
  const best = second.error ? first : first.error || second.problems.length <= first.problems.length ? second : first;
  if (best.error) throw best.error;
  return best;
}
