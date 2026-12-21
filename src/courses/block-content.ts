// Checks the content an author stores in a lesson block, for the block types whose JSON has a shape.
// Everything is plain text (no HTML), so the learner view and the SCORM export can show it without
// sanitizing, and the limits keep one block from growing without bound.

type Json = Record<string, unknown>;

const MAX_ITEMS = 50;
const MAX_HOTSPOTS = 20;

const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;

function items(value: unknown, max: number, check: (item: Json) => boolean): boolean {
  return Array.isArray(value) && value.length <= max && value.every((item) => isObject(item) && check(item));
}

// accordion: { items: [{ title, body }] }, flashcards: { cards: [{ front, back }] },
// timeline: { events: [{ date, title, body }] }
function interactiveProblem(json: unknown): string | null {
  if (!isObject(json)) return 'An interactive block needs a kind and its content.';
  switch (json.kind) {
    case 'accordion':
      return items(json.items, MAX_ITEMS, (i) => isText(i.title, 200) && isText(i.body, 2000)) ? null : 'The accordion items are not valid.';
    case 'flashcards':
      return items(json.cards, MAX_ITEMS, (i) => isText(i.front, 500) && isText(i.back, 1000)) ? null : 'The flashcards are not valid.';
    case 'timeline':
      return items(json.events, MAX_ITEMS, (i) => isText(i.date, 40) && isText(i.title, 200) && isText(i.body, 2000)) ? null : 'The timeline events are not valid.';
    default:
      return 'Unknown interactive kind.';
  }
}

// Hotspots sit on an image block: a pin at x, y (percent of the image) with a tip that opens on click.
export function hotspotsProblem(value: unknown): string | null {
  const ok = items(value, MAX_HOTSPOTS, (h) => isText(h.id, 40) && typeof h.x === 'number' && h.x >= 0 && h.x <= 100 && typeof h.y === 'number' && h.y >= 0 && h.y <= 100 && isText(h.title, 200) && isText(h.body, 1000));
  return ok ? null : 'The image hotspots are not valid.';
}

// The first thing wrong with a block's content, or null when it is fine.
export function blockContentProblem(type: string, json: unknown): string | null {
  if (json === undefined || json === null) return null;
  if (type === 'interactive') return interactiveProblem(json);
  if (type === 'practice') return isObject(json) && Array.isArray(json.questions) && json.questions.length <= MAX_ITEMS ? null : 'The practice questions are not valid.';
  if (type === 'image' && isObject(json) && json.hotspots !== undefined) return hotspotsProblem(json.hotspots);
  return null;
}
