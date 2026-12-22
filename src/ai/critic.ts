// A second reading of a drafted course by the model, as a strict reviewer. It only points at weak spots. It never
// changes the lessons. The notes are kept on the lesson until a person edits it, and show up beside the quality checks.
export const CRITIC_SCHEMA = {
  type: 'object',
  properties: {
    notes: { type: 'array', items: { type: 'object', properties: { lesson: { type: 'integer' }, note: { type: 'string' } }, required: ['lesson', 'note'], additionalProperties: false } },
  },
  required: ['notes'],
  additionalProperties: false,
} as const;

export const CRITIC_INSTRUCTIONS =
  'You are a strict reviewer of a draft training course for adults. Read the lessons and report only real problems that an author should fix. ' +
  'Look for these. A claim that is not in the source material or the brief. A sentence an adult learner will not understand on the first read. A part that does not help the learner reach the goal of its lesson. An example that is not realistic at work. A lesson that repeats another lesson. ' +
  'lesson is the number N of the lesson. note is one or two plain sentences that say what is wrong and what to do about it. No praise, no Markdown. ' +
  'Report at most 8 notes and at most 2 for one lesson. If the course is fine, return an empty list.';

const MAX_NOTES = 8;
const MAX_PER_LESSON = 2;

export type CriticNote = { lessonNumber: number; note: string };

// Keeps only notes about a lesson that exists, with text, within the limits.
export function toCriticNotes(raw: unknown, lessonCount: number): CriticNote[] {
  const perLesson = new Map<number, number>();
  const out: CriticNote[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const lessonNumber = (item as { lesson?: unknown })?.lesson;
    const note = (item as { note?: unknown })?.note;
    if (!Number.isInteger(lessonNumber) || (lessonNumber as number) < 1 || (lessonNumber as number) > lessonCount || typeof note !== 'string') continue;
    const text = note.replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 300);
    const seen = perLesson.get(lessonNumber as number) ?? 0;
    if (!text || seen >= MAX_PER_LESSON) continue;
    perLesson.set(lessonNumber as number, seen + 1);
    out.push({ lessonNumber: lessonNumber as number, note: text });
    if (out.length === MAX_NOTES) break;
  }
  return out;
}
