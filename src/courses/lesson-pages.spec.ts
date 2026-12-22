import { explodeLongText, lessonPages } from './lesson-pages';

const text = (extra: Record<string, unknown> = {}) => ({ type: 'text', contentJson: extra });
const filler = (n: number) => `<p>${Array(n).fill('word').join(' ')}</p>`;
// Heavy enough to fill a screen alone, so the break rule shows through.
const chunk = () => text({ heading: 'Part', body: filler(140) });
const full = (extra: Record<string, unknown> = {}) => text({ ...extra, body: filler(140) });
const image = (layout?: string) => ({ type: 'image', contentJson: layout ? { layout } : {} });

describe('lessonPages', () => {
  it('keeps the opening together and starts a page at the statement, each headed part, practice, interactive and example', () => {
    const blocks = [image(), text({ variant: 'callout' }), full(), full({ variant: 'statement' }), chunk(), chunk(), { type: 'practice', contentJson: {} }, { type: 'interactive', contentJson: {} }, full({ variant: 'example' }), text({ variant: 'self_check' }), text({ body: 'key points' })];
    expect(lessonPages(blocks)).toEqual([0, 0, 0, 1, 2, 3, 4, 5, 6, 6, 6]);
  });

  it('treats a continue block as a break that belongs to no page', () => {
    expect(lessonPages([text({ body: 'a' }), text({ variant: 'continue' }), text({ body: 'b' })])).toEqual([0, -1, 1]);
    expect(lessonPages([text({ variant: 'continue' }), text({ body: 'a' })])).toEqual([-1, 0]);
  });

  it('keeps a picture beside text on the same page as that text', () => {
    expect(lessonPages([full(), image('left'), chunk(), image('right'), chunk()])).toEqual([0, 1, 1, 2, 2]);
  });

  it('leaves a stacked picture with the page it follows', () => {
    expect(lessonPages([chunk(), image(), chunk()])).toEqual([0, 0, 1]);
  });

  it('does not start a page at a self-check even though it has a heading', () => {
    expect(lessonPages([chunk(), text({ variant: 'self_check', heading: 'Check yourself' })])).toEqual([0, 0]);
  });

  it('cuts one long text block at its headings so it becomes several steps', () => {
    const para = (n: number) => `<p>${Array(n).fill('word').join(' ')}</p>`;
    const block = { id: 'b', type: 'text', contentJson: { body: `${para(10)}<h3>Alpha</h3>${para(20)}<h3>Beta</h3>${para(20)}` } };
    const cut = explodeLongText([block]);
    expect(cut).toHaveLength(3);
    expect(cut.map((b) => (b.contentJson as { heading?: string }).heading)).toEqual([undefined, 'Alpha', 'Beta']);
    expect(lessonPages(cut)).toEqual([0, 0, 0]);
  });

  it('cuts a long section between paragraphs, each piece being a new step', () => {
    const para = `<p>${Array(60).fill('word').join(' ')}</p>`;
    const cut = explodeLongText([{ id: 'b', type: 'text', contentJson: { body: `<h3>Long</h3>${para.repeat(6)}` } }]);
    expect(cut.length).toBeGreaterThan(2);
    expect(lessonPages(cut)).toEqual(cut.map((_, i) => i));
  });

  it('leaves short text, text with variants and other blocks alone', () => {
    const short = { id: 'a', type: 'text', contentJson: { body: '<p>Short.</p>' } };
    const callout = { id: 'c', type: 'text', contentJson: { variant: 'callout', body: 'x' } };
    expect(explodeLongText([short, callout, { id: 'i', type: 'image', contentJson: {} }])).toEqual([short, callout, { id: 'i', type: 'image', contentJson: {} }]);
  });

  it('joins one-line pages so no screen holds a single short line', () => {
    const short = (extra: Record<string, unknown>) => text({ body: 'One short line.', ...extra });
    expect(lessonPages([short({ heading: 'A' }), short({ variant: 'statement' }), short({ heading: 'B' })])).toEqual([0, 0, 0]);
  });

  it('stops joining when a page would no longer fit one screen', () => {
    expect(lessonPages([text({ heading: 'A', body: filler(80) }), text({ heading: 'B', body: filler(80) })])).toEqual([0, 1]);
  });

  it('never joins across a continue block', () => {
    expect(lessonPages([text({ body: 'a' }), text({ variant: 'continue' }), text({ body: 'b' })])).toEqual([0, -1, 1]);
  });

  it('keeps a practice or interactive block on a screen of its own', () => {
    const short = text({ heading: 'A', body: 'One line.' });
    expect(lessonPages([short, { type: 'practice', contentJson: {} }, text({ heading: 'B', body: 'One line.' })])).toEqual([0, 1, 2]);
    expect(lessonPages([short, { type: 'interactive', contentJson: {} }])).toEqual([0, 1]);
  });

  it('pulls a tiny last page back onto a page that is a little over a screen', () => {
    expect(lessonPages([text({ heading: 'A', body: filler(135) }), text({ heading: 'B', body: 'Tiny.' })])).toEqual([0, 0]);
  });
});
