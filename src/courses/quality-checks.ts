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

const hasPersonalData = (text: string) => EMAIL.test(text) || IBAN.test(text) || PHONE.test(text);

const rank = { blocker: 0, warning: 1, ok: 2 };

function textOf(json: unknown): string {
  const body = (json as { body?: unknown } | null)?.body;
  return typeof body === 'string' ? body.replace(/<[^>]+>/g, ' ') : '';
}

export const blockersOf = (checks: QualityCheck[]) => checks.filter((c) => c.severity === 'blocker');
