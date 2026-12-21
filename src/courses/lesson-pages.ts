// How a reading lesson is cut into pages, one idea at a time. The app and the offline player both need the
// same pages, so the rule lives here as one small function over the block list. The frontend keeps a copy
// in lib/lesson-pages.ts with the same cases in its tests.
//
// A page starts at a headed paragraph, a practice block, something to open or an example. A "continue" block
// is an explicit break and belongs to no page. A picture that sits beside text (layout left or right) travels
// with the text that follows it, so the pair is never split across two pages.

type Row = { type: string; contentJson: unknown };

const json = (b: Row) => (b.contentJson && typeof b.contentJson === 'object' ? (b.contentJson as Record<string, unknown>) : {});
const isPlainText = (b: Row) => b.type === 'text' && (json(b).variant === undefined || json(b).variant === 'paragraph');
export const isContinueBlock = (b: Row) => b.type === 'text' && json(b).variant === 'continue';
export const isSideImage = (b: Row) => b.type === 'image' && (json(b).layout === 'left' || json(b).layout === 'right');
const startsPage = (b: Row) => (isPlainText(b) && typeof json(b).heading === 'string' && json(b).heading !== '') || b.type === 'practice' || b.type === 'interactive' || (b.type === 'text' && json(b).variant === 'example');

// The page number of every block, counted from 0, or -1 for a continue block.
export function lessonPages(blocks: Row[]): number[] {
  const out: number[] = [];
  let page = 0;
  let pageHasBlocks = false;
  let joinNext = false;
  blocks.forEach((block, i) => {
    if (isContinueBlock(block)) {
      if (pageHasBlocks) page++;
      pageHasBlocks = false;
      joinNext = false;
      out.push(-1);
      return;
    }
    const next = blocks[i + 1];
    const leadsText = isSideImage(block) && next !== undefined && startsPage(next);
    if ((startsPage(block) || leadsText) && pageHasBlocks && !joinNext) {
      page++;
    }
    joinNext = leadsText;
    pageHasBlocks = true;
    out.push(page);
  });
  return out;
}
