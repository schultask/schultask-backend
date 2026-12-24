import { NotFoundException } from '@nestjs/common';
import type { Course, Lesson, LessonBlock, Module } from '@prisma/client';
import { answerFeedback } from './grading';

// Everything the learner UI shows about a course that is derived rather than
// stored: card facts, per-lesson status, locking, the next lesson. Pure
// functions over the course tree plus the set of lessons the learner has
// finished, so the rules live in one place and are easy to reason about.

export type CourseTree = Course & {
  modules: (Module & { lessons: (Lesson & { blocks: LessonBlock[] })[] })[];
};
type LessonWithBlocks = Lesson & { blocks: LessonBlock[] };

export type LessonKind = 'video' | 'reading' | 'quiz';
export type LessonStatus = 'completed' | 'in_progress' | 'not_started' | 'locked';

// The limit one learner has: the author's limit plus whatever a manager granted
// that learner. Still 0 (unlimited) when the author set no limit.
export function quizAttemptLimit(content: QuizContent, grantedAttempts: number) {
  const max = quizMaxAttempts(content);
  return max > 0 ? max + grantedAttempts : 0;
}

// What a learner may do with one quiz, given how many times they submitted it,
// whether they passed, their limit (0 = unlimited) and the pass mark (0 = none).
// Submitting stops at the limit. The answer key stays closed until the quiz is
// passed or the attempts are used up, so it cannot be read first and then used
// to pass (FA2.2.17). A quiz with no limit and no pass mark proves nothing and
// gates nothing, so it gives live feedback after each question.
export function quizAccess(attemptsMade: number, passed: boolean, limit: number, passMarkPct: number) {
  const exhausted = limit > 0 && attemptsMade >= limit;
  return { canSubmit: !exhausted, canSeeAnswers: passed || exhausted || (limit === 0 && passMarkPct === 0) };
}

export type QuizQuestion = {
  id: string;
  prompt: string;
  options: { id: string; text: string; outcome?: string }[];
  type?: 'single' | 'multiple' | 'text' | 'numeric' | 'fill_blank' | 'match' | 'order' | 'hotspot' | 'survey' | 'essay' | 'personality';
  imageBlockId?: string;
  regions?: { x: number; y: number; w: number; h: number }[];
  style?: 'words';
  blanks?: string[][];
  wordBank?: boolean;
  distractors?: string[];
  pairs?: { id: string; left: string; correctOptionId?: string }[];
  correctOptionId?: string;
  correctOptionIds?: string[];
  // text: the typed answers that count as right. numeric: the right number and how far off is still right.
  acceptedAnswers?: string[];
  numericAnswer?: number;
  tolerance?: number;
  explanation?: string;
  topic?: string;
  // The lesson this question tests, when the author or the AI said so. Never sent to learners.
  lessonId?: string;
};
// maxAttempts: how many submissions the learner gets. Absent or 0 = unlimited.
export type QuizContent = { questions: QuizQuestion[]; passingScorePct?: number; maxAttempts?: number };

// Anything but a positive whole number means "no limit", so a bad value in
// stored content can never lock learners out.
export function quizMaxAttempts(content: QuizContent) {
  return Number.isInteger(content.maxAttempts) && (content.maxAttempts as number) > 0 ? (content.maxAttempts as number) : 0;
}

export function isQuizContent(value: unknown): value is QuizContent {
  return !!value && typeof value === 'object' && Array.isArray((value as { questions?: unknown }).questions);
}

// The feedback for one question of a practice block, for a learner and for an author's preview.
export function practiceFeedback(content: unknown, dto: { questionId: string; answer: string | string[] }) {
  const question = isQuizContent(content) ? content.questions.find((q) => q.id === dto.questionId) : undefined;
  if (!question) throw new NotFoundException('Question not found');
  return answerFeedback(question, dto.answer);
}

function quizOf(lesson: LessonWithBlocks) {
  for (const block of lesson.blocks) {
    if (block.type === 'quiz' && isQuizContent(block.contentJson)) {
      return { blockId: block.id, content: block.contentJson };
    }
  }
  return null;
}

// The statement a learner confirms in an acknowledgement block ('' when the author left it empty).
export function acknowledgementText(content: unknown): string {
  const text = (content as { text?: unknown } | null)?.text;
  return typeof text === 'string' ? text.trim() : '';
}

export function lessonKind(lesson: LessonWithBlocks): LessonKind {
  if (lesson.blocks.some((b) => b.type === 'quiz')) return 'quiz';
  if (lesson.blocks.some((b) => b.type === 'video')) return 'video';
  return 'reading';
}

export function courseCard(course: CourseTree) {
  const lessons = course.modules.flatMap((m) => m.lessons);
  return {
    category: course.category,
    difficulty: course.difficulty,
    moduleCount: course.modules.length,
    lessonCount: lessons.length,
    durationMinutes: lessons.reduce((sum, l) => sum + l.durationMinutes, 0),
    languages: course.languages,
  };
}

export type LessonMeta = {
  kind: LessonKind;
  durationMinutes: number;
  status: LessonStatus;
  required: boolean;
  tags: string[];
  quiz: { questionCount: number; passMarkPct: number; attempt: number; maxAttempts: number; exhausted: boolean; timed: boolean } | null;
};

// Modules unlock in order: a module opens once every required lesson of the
// one before it is completed.
export function learnerProgress(
  course: CourseTree,
  completed: Set<string>,
  started: boolean,
  quizAttempts: Map<string, number>,
  grantedAttempts: Map<string, number>,
) {
  const lessonMeta: Record<string, LessonMeta> = {};
  const modules: { id: string; title: string; lessonCount: number; completedLessonCount: number }[] = [];
  const next: { lesson: LessonWithBlocks; moduleIndex: number; lessonIndex: number }[] = [];
  let lessonIndex = 0;
  let previousDone = true;

  course.modules.forEach((module, moduleIndex) => {
    for (const lesson of module.lessons) {
      lessonIndex++;
      // Lessons open one after the other: a lesson waits until every required lesson before it is done.
      const locked = !previousDone;
      const done = completed.has(lesson.id);
      if (lesson.required && !done) previousDone = false;
      if (!done && !locked && next.length === 0) next.push({ lesson, moduleIndex: moduleIndex + 1, lessonIndex });
      const quiz = quizOf(lesson);
      lessonMeta[lesson.id] = {
        kind: lessonKind(lesson),
        durationMinutes: lesson.durationMinutes,
        status: done ? 'completed' : locked ? 'locked' : 'not_started',
        required: lesson.required,
        tags: lesson.tags,
        quiz: quiz
          ? {
              questionCount: quiz.content.questions.length,
              passMarkPct: quiz.content.passingScorePct ?? 0,
              attempt: Math.min((quizAttempts.get(quiz.blockId) ?? 0) + 1, quizAttemptLimit(quiz.content, grantedAttempts.get(quiz.blockId) ?? 0) || Infinity),
              maxAttempts: quizAttemptLimit(quiz.content, grantedAttempts.get(quiz.blockId) ?? 0),
              exhausted: !quizAccess(quizAttempts.get(quiz.blockId) ?? 0, false, quizAttemptLimit(quiz.content, grantedAttempts.get(quiz.blockId) ?? 0), quiz.content.passingScorePct ?? 0).canSubmit,
              timed: false,
            }
          : null,
      };
    }
    modules.push({
      id: module.id,
      title: module.title,
      lessonCount: module.lessons.length,
      completedLessonCount: module.lessons.filter((l) => completed.has(l.id)).length,
    });
  });

  const active = next[0] ?? null;
  if (active && started) lessonMeta[active.lesson.id].status = 'in_progress';

  return {
    lessonMeta,
    modules,
    completedLessonCount: modules.reduce((sum, m) => sum + m.completedLessonCount, 0),
    currentLessonId: active?.lesson.id ?? null,
    nextLesson: active
      ? {
          id: active.lesson.id,
          title: active.lesson.title,
          kind: lessonKind(active.lesson),
          durationMinutes: active.lesson.durationMinutes,
          moduleIndex: active.moduleIndex,
          lessonIndex: active.lessonIndex,
        }
      : null,
  };
}

// Why a lesson cannot be completed yet, or null when it can. The server
// asks this before it records a completion, so a direct call cannot skip a
// locked module or an unpassed quiz. `doneBlocks` are the learner's
// BlockCompletion rows (quiz blocks passed).
export function completionBlocker(
  course: CourseTree,
  lessonId: string,
  completed: Set<string>,
  doneBlocks: Set<string>,
): { code: 'lesson_locked' } | { code: 'blocks_incomplete'; blockIds: string[] } | null {
  let previousDone = true;
  for (const module of course.modules) {
    for (const lesson of module.lessons) {
      if (lesson.id !== lessonId) {
        if (lesson.required && !completed.has(lesson.id)) previousDone = false;
        continue;
      }
      if (!previousDone) return { code: 'lesson_locked' };
      // A quiz must be passed and an acknowledgement confirmed (both leave a BlockCompletion row).
      const open = lesson.blocks
        .filter(
          (b) =>
            !doneBlocks.has(b.id) &&
            ((b.type === 'quiz' && isQuizContent(b.contentJson) && b.contentJson.questions.length > 0) ||
              (b.type === 'acknowledgement' && acknowledgementText(b.contentJson) !== '')),
        )
        .map((b) => b.id);
      return open.length ? { code: 'blocks_incomplete', blockIds: open } : null;
    }
  }
  return null;
}

// Progress is the share of required lessons done (optional lessons don't
// count, see Lesson.required); a course with no required lesson counts all.
export function enrollmentProgress(course: CourseTree, completed: Set<string>) {
  const lessons = course.modules.flatMap((m) => m.lessons);
  const counted = lessons.some((l) => l.required) ? lessons.filter((l) => l.required) : lessons;
  const done = counted.filter((l) => completed.has(l.id)).length;
  return counted.length ? Math.round((done / counted.length) * 100) : 0;
}

export function certificateInfo(course: CourseTree, completed: boolean) {
  const lessons = course.modules.flatMap((m) => m.lessons);
  const lastQuiz = lessons.map(quizOf).filter((q) => q !== null).at(-1);
  return {
    available: completed,
    requiredLessonCount: lessons.filter((l) => l.required).length,
    finalQuizPassMarkPct: lastQuiz?.content.passingScorePct ?? null,
  };
}

export const toIsoDate = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

// FA2.1.7: a text block can ask for a minimum time (contentJson.minSeconds). A lesson asks for the sum of
// its blocks' minimums, each capped at an hour so a typo cannot lock a lesson for good.
const MAX_BLOCK_MIN_SECONDS = 3600;
export function lessonMinSeconds(blocks: { type: string; contentJson: unknown }[]): number {
  return blocks.reduce((sum, b) => {
    const seconds = b.type === 'text' ? (b.contentJson as { minSeconds?: unknown } | null)?.minSeconds : 0;
    return sum + (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? Math.min(Math.floor(seconds), MAX_BLOCK_MIN_SECONDS) : 0);
  }, 0);
}

// Seconds the learner still has to wait: 0 when the rule is met. A lesson never opened has all of it left.
export function minimumTimeLeft(minSeconds: number, openedAt: Date | null, now: Date): number {
  if (minSeconds <= 0) return 0;
  if (!openedAt) return minSeconds;
  return Math.max(0, Math.ceil(minSeconds - (now.getTime() - openedAt.getTime()) / 1000));
}
