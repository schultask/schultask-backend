// Ties a drafted part of a lesson to the author's own document. The model copies one sentence from the source for each
// part. We only believe it when that sentence really is in the document, so a made-up quote earns nothing.
export type SourceDoc = { name: string; text: string };

const MIN_QUOTE_CHARS = 20;
const MAX_QUOTE_CHARS = 300;

// Case, quote marks, dashes and spacing differ between a PDF and the model's copy, so they are ignored.
const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    // The model often ends a cut sentence with a full stop, or the source goes on after a comma.
    .replace(/[\s.,;:!?"']+$/, '');

export type Citation = { document: string; quote: string };

export function findCitation(quote: unknown, docs: SourceDoc[]): Citation | null {
  if (typeof quote !== 'string') return null;
  const wanted = normalize(quote);
  if (wanted.length < MIN_QUOTE_CHARS) return null;
  const doc = docs.find((d) => normalize(d.text).includes(wanted));
  return doc ? { document: doc.name, quote: quote.replace(/\s+/g, ' ').trim().slice(0, MAX_QUOTE_CHARS) } : null;
}
