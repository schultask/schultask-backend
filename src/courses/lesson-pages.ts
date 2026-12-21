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
const startsPage = (b: Row) => json(b).pageStart === true || (isPlainText(b) && typeof json(b).heading === 'string' && json(b).heading !== '') || b.type === 'practice' || (b.type === 'text' && json(b).variant === 'statement') || b.type === 'interactive' || (b.type === 'text' && json(b).variant === 'example');

// A lesson written as one long text block would be one page. Its html is cut at each heading, and a section that
// is still long is cut again between paragraphs, so every piece is a short step. A piece after the first in a section
// carries `pageStart` so it still begins a page. The cut blocks are only for showing, nothing is saved.
const MAX_STEP_WORDS = 130;
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
const headingText = (html: string) => (/^<h[23][^>]*>([\s\S]*?)<\/h[23]>/i.exec(html)?.[1] ?? '').replace(/<[^>]+>/g, '').trim();

function cutSection(html: string): string[] {
  if (words(html) <= MAX_STEP_WORDS * 1.3) return [html];
  const pieces: string[] = [];
  let current = '';
  for (const part of html.split(/(?=<(?:p|ul|ol|blockquote)\b)/i)) {
    if (current && words(current) + words(part) > MAX_STEP_WORDS) {
      pieces.push(current);
      current = '';
    }
    current += part;
  }
  if (current) pieces.push(current);
  return pieces;
}

export function explodeLongText<T extends { id: string; type: string; contentJson: unknown }>(blocks: T[]): T[] {
  return blocks.flatMap((block) => {
    const content = json(block);
    const body = content.body;
    if (!isPlainText(block) || typeof body !== 'string') return [block];
    const sections = body.split(/(?=<h[23]\b)/i).filter((s) => s.trim() !== '');
    const pieces = sections.flatMap((section) => cutSection(section).map((html, i) => ({ html, firstOfSection: i === 0 })));
    if (pieces.length < 2) return [block];
    return pieces.map(({ html, firstOfSection }, i) => {
      const heading = firstOfSection ? headingText(html) : '';
      const extra = heading ? { heading } : !firstOfSection || i > 0 ? { pageStart: true } : {};
      return { ...block, id: `${block.id}~${i}`, contentJson: { ...content, body: html, ...extra } };
    });
  });
}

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
