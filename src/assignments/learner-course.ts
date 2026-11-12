import type { Course, Lesson, LessonBlock, Module } from '@prisma/client';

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

export const MAX_QUIZ_ATTEMPTS = 3;

export type QuizQuestion = {
  id: string;
  prompt: string;
  options: { id: string; text: string }[];
  type?: 'single' | 'multiple';
  correctOptionId?: string;
  correctOptionIds?: string[];
  explanation?: string;
  topic?: string;
};
export type QuizContent = { questions: QuizQuestion[]; passingScorePct?: number };

export function isQuizContent(value: unknown): value is QuizContent {
  return !!value && typeof value === 'object' && Array.isArray((value as { questions?: unknown }).questions);
}

function quizOf(lesson: LessonWithBlocks) {
  for (const block of lesson.blocks) {
    if (block.type === 'quiz' && isQuizContent(block.contentJson)) {
      return { blockId: block.id, content: block.contentJson };
    }
  }
  return null;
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
  quiz: { questionCount: number; passMarkPct: number; attempt: number; maxAttempts: number; timed: boolean } | null;
};

// Modules unlock in order: a module opens once every required lesson of the
// one before it is completed.
export function learnerProgress(
  course: CourseTree,
  completed: Set<string>,
  started: boolean,
  quizAttempts: Map<string, number>,
) {
  const lessonMeta: Record<string, LessonMeta> = {};
  const modules: { id: string; title: string; lessonCount: number; completedLessonCount: number }[] = [];
  const next: { lesson: LessonWithBlocks; moduleIndex: number; lessonIndex: number }[] = [];
  let lessonIndex = 0;
  let previousDone = true;

  course.modules.forEach((module, moduleIndex) => {
    const locked = !previousDone;
    for (const lesson of module.lessons) {
      lessonIndex++;
      const done = completed.has(lesson.id);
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
              attempt: Math.min((quizAttempts.get(quiz.blockId) ?? 0) + 1, MAX_QUIZ_ATTEMPTS),
              maxAttempts: MAX_QUIZ_ATTEMPTS,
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
    previousDone = module.lessons.filter((l) => l.required).every((l) => completed.has(l.id));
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
    const lesson = module.lessons.find((l) => l.id === lessonId);
    if (lesson) {
      if (!previousDone) return { code: 'lesson_locked' };
      const open = lesson.blocks
        .filter((b) => b.type === 'quiz' && isQuizContent(b.contentJson) && b.contentJson.questions.length > 0 && !doneBlocks.has(b.id))
        .map((b) => b.id);
      return open.length ? { code: 'blocks_incomplete', blockIds: open } : null;
    }
    previousDone = module.lessons.filter((l) => l.required).every((l) => completed.has(l.id));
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
