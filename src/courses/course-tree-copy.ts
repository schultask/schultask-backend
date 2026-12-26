import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

type Block = { id: string; type: Prisma.LessonBlockCreateWithoutLessonInput['type']; contentUrl: string | null; contentKey: string | null; contentJson: Prisma.JsonValue; sortOrder: number };
type Module = {
  title: string;
  sortOrder: number;
  lessons: { title: string; sortOrder: number; durationMinutes: number; required: boolean; tags: string[]; aiWritten: boolean; reviewedAt: Date | null; aiNotes: Prisma.JsonValue; blocks: Block[] }[];
};

const json = (value: Prisma.JsonValue) => (value === null ? undefined : (value as Prisma.InputJsonValue));

// A hotspot question names an image block of its lesson, so it has to name the copy.
function relink(content: Prisma.JsonValue, ids: Map<string, string>): Prisma.JsonValue {
  const questions = (content as { questions?: { imageBlockId?: string }[] } | null)?.questions;
  if (!Array.isArray(questions)) return content;
  return { ...(content as object), questions: questions.map((q) => (q.imageBlockId ? { ...q, imageBlockId: ids.get(q.imageBlockId) ?? q.imageBlockId } : q)) } as Prisma.JsonValue;
}

// The nested create that gives a new course the modules, lessons and blocks of another one.
// mediaKeys holds, per block id, the block's own copy of an uploaded file.
export function copyModules(modules: Module[], mediaKeys = new Map<string, string>()) {
  const ids = new Map(modules.flatMap((m) => m.lessons.flatMap((l) => l.blocks.map((b) => [b.id, randomUUID()] as const))));
  return {
    create: modules.map((m) => ({
      title: m.title,
      sortOrder: m.sortOrder,
      lessons: {
        create: m.lessons.map((l) => ({
          title: l.title,
          sortOrder: l.sortOrder,
          durationMinutes: l.durationMinutes,
          required: l.required,
          tags: l.tags,
          aiWritten: l.aiWritten,
          reviewedAt: l.reviewedAt,
          aiNotes: json(l.aiNotes),
          blocks: {
            create: l.blocks.map((b) => ({ id: ids.get(b.id), type: b.type, contentUrl: b.contentUrl, contentKey: mediaKeys.get(b.id), contentJson: json(relink(b.contentJson, ids)), sortOrder: b.sortOrder })),
          },
        })),
      },
    })),
  };
}
