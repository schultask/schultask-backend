import { CourseTree, isQuizContent } from '../assignments/learner-course';
import { hasAnswerKey } from '../assignments/grading';
import { isUnfilledPlaceholder } from './block-content';
// The checks behind the studio review, the publish dialog and the publish
// route itself. A blocker stops publishing; a warning does not. Only things
// that can be computed from the content are reported.

export type QualityCheck = { id: string; severity: 'ok' | 'warning' | 'blocker'; message: string; lessonId: string | null };

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?\b/;
const PHONE = /(?:\+|\b00)\d{2}[\d\s/()-]{7,}\d/;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function qualityChecks(course: CourseTree): QualityCheck[] {
  const lessons = course.modules.flatMap((m) => m.lessons);
  const checks: QualityCheck[] = [];

  if (lessons.length === 0) {
    checks.push({ id: 'chk_empty', severity: 'blocker', message: 'The course has no lessons. Add at least one before publishing.', lessonId: null });
    return checks;
  }

  for (const lesson of lessons) {
    const pending = lesson.blocks.filter(isUnfilledPlaceholder).length;
    if (pending > 0) {
      checks.push({ id: `chk_pictures_${lesson.id}`, severity: 'warning', message: `Lesson "${lesson.title}" has ${plural(pending, 'picture', 'pictures')} to add. Learners do not see them until you do.`, lessonId: lesson.id });
    }
  }

  for (const lesson of lessons) checks.push(...lessonDesignChecks(lesson));
  checks.push(...untestedLessonChecks(lessons));
  checks.push(...reviewerNotes(lessons));
  checks.push(...unsourcedChecks(lessons));

  let quizQuestions = 0;
  let withoutExplanation = 0;
  let firstWithoutExplanation: string | null = null;
  for (const lesson of lessons) {
    for (const block of lesson.blocks) {
      if (block.type !== 'quiz' && block.type !== 'practice') continue;
      const questions = isQuizContent(block.contentJson) ? block.contentJson.questions : [];
      if (questions.length === 0) {
        checks.push({ id: `chk_noquestions_${block.id}`, severity: 'blocker', message: `Quiz "${lesson.title}" has no questions. Add one or remove the quiz.`, lessonId: lesson.id });
      }
      questions.forEach((q, i) => {
        if (block.type === 'quiz') quizQuestions++;
        if (!hasAnswerKey(q)) {
          checks.push({ id: `chk_correct_${q.id}`, severity: 'blocker', message: `Quiz has no correct answer marked in question ${i + 1}. Fix it before publishing.`, lessonId: lesson.id });
        }
        if (!q.explanation?.trim()) {
          withoutExplanation++;
          firstWithoutExplanation ??= lesson.id;
        }
      });
    }
  }

  if (course.aiGenerated) {
    const done = lessons.filter((l) => l.reviewedAt).length;
    checks.push({
      id: 'chk_reviewed',
      severity: done === lessons.length ? 'ok' : 'warning',
      message: `${done} of ${lessons.length} lessons reviewed`,
      lessonId: null,
    });
  }
  if (quizQuestions > 0) checks.push({ id: 'chk_quiz', severity: 'ok', message: `Quiz has ${plural(quizQuestions, 'question', 'questions')}`, lessonId: null });
  if (withoutExplanation > 0) {
    checks.push({ id: 'chk_expl', severity: 'warning', message: `${plural(withoutExplanation, 'quiz question has', 'quiz questions have')} no explanation`, lessonId: firstWithoutExplanation });
  }

  const pii = lessons.find((l) => l.blocks.some((b) => b.type === 'text' && hasPersonalData(textOf(b.contentJson))));
  checks.push(
    pii
      ? { id: 'chk_pii', severity: 'warning', message: `Lesson "${pii.title}" may contain an email address, phone number or IBAN`, lessonId: pii.id }
      : { id: 'chk_pii', severity: 'ok', message: 'No email addresses, phone numbers or IBANs found', lessonId: null },
  );

  return checks.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

// A part the AI wrote from the author's document carries `source` when a quote was found in it, or `unsourced` when not.
function unsourcedChecks(lessons: CourseTree['modules'][number]['lessons']): QualityCheck[] {
  return lessons.flatMap((l) => {
    const parts = l.blocks.filter((b) => b.type === 'text' && (hasKey(b.contentJson, 'source') || hasKey(b.contentJson, 'unsourced')));
    const unbacked = parts.filter((b) => hasKey(b.contentJson, 'unsourced')).length;
    return unbacked > 0 ? [{ id: `chk_unsourced_${l.id}`, severity: 'warning' as const, message: `Lesson "${l.title}" has ${unbacked} of ${plural(parts.length, 'part', 'parts')} that your document does not back. Check them against the document or remove them.`, lessonId: l.id }] : [];
  });
}
const hasKey = (json: unknown, key: string) => !!json && typeof json === 'object' && key in json;

// What the AI reviewer found weak, until a person has edited the lesson.
function reviewerNotes(lessons: CourseTree['modules'][number]['lessons']): QualityCheck[] {
  return lessons.flatMap((l) => {
    const notes = l.reviewedAt || !Array.isArray(l.aiNotes) ? [] : l.aiNotes.filter((n): n is string => typeof n === 'string' && n.trim() !== '');
    return notes.map((note, i) => ({ id: `chk_review_${l.id}_${i}`, severity: 'warning' as const, message: `AI review of "${l.title}": ${note}`, lessonId: l.id }));
  });
}

// Every lesson should be tested by something: a practice block of its own or a quiz question that names it.
// Only courses whose quiz questions name their lessons are checked, since a plain quiz cannot tell us.
function untestedLessonChecks(lessons: CourseTree['modules'][number]['lessons']): QualityCheck[] {
  const quizQuestions = lessons.flatMap((l) => l.blocks.flatMap((b) => (b.type === 'quiz' && isQuizContent(b.contentJson) ? b.contentJson.questions : [])));
  const tested = new Set(quizQuestions.flatMap((q) => (q.lessonId ? [q.lessonId] : [])));
  if (tested.size === 0) return [];
  return lessons
    .filter((l) => l.blocks.some((b) => b.type === 'text') && !l.blocks.some((b) => b.type === 'quiz'))
    .filter((l) => !tested.has(l.id) && !l.blocks.some((b) => b.type === 'practice' && isQuizContent(b.contentJson) && b.contentJson.questions.length > 0))
    .map((l) => ({ id: `chk_untested_${l.id}`, severity: 'warning' as const, message: `Nothing tests lesson "${l.title}". Add a quiz question or a practice block for it.`, lessonId: l.id }));
}

// Lesson design, from what a learner meets. Warnings only, since a lesson can be right without them.
const MAX_TEXT_RUN_WORDS = 120;
// Only what the checks read, so a lesson the AI has just written can be checked before it is saved.
export type DesignLesson = { id: string; title: string; blocks: { type: string; contentJson: unknown; sortOrder: number; contentKey: string | null }[] };
type LessonBlocks = DesignLesson;

const variantOf = (json: unknown) => (json as { variant?: unknown } | null)?.variant;
const isPlainText = (b: LessonBlocks['blocks'][number]) => b.type === 'text' && (variantOf(b.contentJson) === undefined || variantOf(b.contentJson) === 'paragraph');
const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

export function lessonDesignChecks(lesson: LessonBlocks): QualityCheck[] {
  const blocks = [...lesson.blocks].sort((a, b) => a.sortOrder - b.sortOrder);
  if (!blocks.some((b) => b.type === 'text')) return [];
  const out: QualityCheck[] = [];
  const warn = (id: string, message: string) => out.push({ id: `${id}_${lesson.id}`, severity: 'warning', message: `Lesson "${lesson.title}" ${message}`, lessonId: lesson.id });

  if (!blocks.some((b) => b.type === 'text' && variantOf(b.contentJson) === 'callout')) {
    warn('chk_goal', 'has no goal box. Start with what the learner will be able to do.');
  }

  // Plain paragraphs that follow each other form one run. Anything else, a picture included, ends it.
  let run = 0;
  let longest = 0;
  for (const block of blocks) {
    run = isPlainText(block) ? run + wordCount(textOf(block.contentJson)) : 0;
    longest = Math.max(longest, run);
  }
  if (longest > MAX_TEXT_RUN_WORDS) {
    warn('chk_run', `has ${longest} words of text in a row. Break it up after ${MAX_TEXT_RUN_WORDS} with a picture, a question or something to open.`);
  }

  const noAlt = blocks.filter((b) => b.type === 'image' && b.contentKey && !String((b.contentJson as { alt?: unknown } | null)?.alt ?? '').trim()).length;
  if (noAlt > 0) warn('chk_alt', `has ${plural(noAlt, 'picture', 'pictures')} without alt text. Screen reader users cannot tell what ${noAlt === 1 ? 'it shows' : 'they show'}.`);

  if (!blocks.some((b) => b.type === 'practice' || b.type === 'interactive' || b.type === 'quiz')) {
    warn('chk_active', 'is only reading. Add a practice question or something to open.');
  }
  return out;
}

const hasPersonalData = (text: string) => EMAIL.test(text) || IBAN.test(text) || PHONE.test(text);

const rank = { blocker: 0, warning: 1, ok: 2 };

function textOf(json: unknown): string {
  const body = (json as { body?: unknown } | null)?.body;
  return typeof body === 'string' ? body.replace(/<[^>]+>/g, ' ') : '';
}

export const blockersOf = (checks: QualityCheck[]) => checks.filter((c) => c.severity === 'blocker');
