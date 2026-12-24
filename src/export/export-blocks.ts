import { isUnfilledPlaceholder } from '../courses/block-content';
import { explodeLongText, lessonPages } from '../courses/lesson-pages';

// How each lesson block is written into the SCORM package's course-data.js. The offline player
// (scorm/templates/player.js) reads exactly these fields. Files that must ship in the zip are
// collected in `assets`, and the block points at them by their path inside the zip.

export type ExportBlockRow = {
  id: string;
  type: string;
  contentUrl: string | null;
  contentKey: string | null;
  contentJson: unknown;
};
export type ExportAsset = { key: string; name: string };

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const text = (value: unknown) => (typeof value === 'string' ? value : '');

function asset(block: ExportBlockRow, assets: ExportAsset[]): string | undefined {
  if (!block.contentKey) return undefined;
  const name = `assets/${block.id}/${block.contentKey.split('/').pop() ?? 'asset'}`;
  assets.push({ key: block.contentKey, name });
  return name;
}

// A lesson's blocks. A hotspot question names an image block of the lesson, so its picture is looked up
// among the exported image blocks and the question gets that file's path.
export function exportLessonBlocks(blocks: ExportBlockRow[], assets: ExportAsset[]): Record<string, unknown>[] {
  const shown = explodeLongText(blocks.filter((block) => !isUnfilledPlaceholder(block)));
  const pages = lessonPages(shown);
  // `page` is what the offline player groups by, so it shows the lesson one page at a time like the app does.
  const exported: Record<string, unknown>[] = shown.map((block, i) => ({ ...exportBlock(block, assets), page: pages[i] }));
  const imagePath = new Map(exported.filter((b) => b.type === 'image').map((b) => [b.id as string, b.assetPath as string | undefined]));
  for (const block of exported) {
    if (block.type !== 'quiz' && block.type !== 'practice') continue;
    block.questions = (block.questions as Record<string, unknown>[]).map((q) => (q && q.type === 'hotspot' ? { ...q, imageAssetPath: imagePath.get(String(q.imageBlockId)) } : q));
  }
  return exported;
}

export function exportBlock(block: ExportBlockRow, assets: ExportAsset[]): Record<string, unknown> {
  const json = record(block.contentJson);
  const base = { id: block.id, type: block.type };
  switch (block.type) {
    case 'text':
      // Callouts, examples, self-checks and numbered cards keep their own fields, the player draws each one.
      return {
        ...base,
        body: text(json.body),
        variant: text(json.variant) || undefined,
        label: text(json.label) || undefined,
        title: text(json.title) || undefined,
        prompt: text(json.prompt) || undefined,
        answer: text(json.answer) || undefined,
        items: Array.isArray(json.items) ? json.items : undefined,
      };
    case 'quiz':
    case 'practice':
      return {
        ...base,
        scenario: block.type === 'practice' ? text(json.scenario) || undefined : undefined,
        questions: Array.isArray(json.questions) ? json.questions : [],
        passingScorePct: typeof json.passingScorePct === 'number' ? json.passingScorePct : undefined,
        maxAttempts: block.type === 'quiz' && typeof json.maxAttempts === 'number' ? json.maxAttempts : undefined,
      };
    case 'image':
      return {
        ...base,
        assetPath: asset(block, assets),
        alt: text(json.alt),
        role: text(json.role) || undefined,
        layout: text(json.layout) || undefined,
        caption: text(json.caption),
        size: text(json.size),
        align: text(json.align),
        hotspots: Array.isArray(json.hotspots) ? json.hotspots : [],
      };
    case 'video':
    case 'audio':
      return { ...base, assetPath: asset(block, assets), contentUrl: block.contentUrl ?? undefined };
    case 'acknowledgement':
      return { ...base, text: text(json.text) };
    case 'interactive':
      return { ...base, content: json };
    default:
      // file and embed: a link out. The offline player shows it as a link, never inside a frame.
      return { ...base, contentUrl: block.contentUrl ?? undefined };
  }
}
