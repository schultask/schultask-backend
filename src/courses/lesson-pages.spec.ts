import { lessonPages } from './lesson-pages';

const text = (extra: Record<string, unknown> = {}) => ({ type: 'text', contentJson: extra });
const chunk = () => text({ heading: 'Part', body: '<p>x</p>' });
const image = (layout?: string) => ({ type: 'image', contentJson: layout ? { layout } : {} });

describe('lessonPages', () => {
  it('keeps the opening together and starts a page at each headed part, practice, interactive and example', () => {
    const blocks = [image(), text({ variant: 'callout' }), text({ body: 'intro' }), text({ variant: 'statement' }), chunk(), chunk(), { type: 'practice', contentJson: {} }, { type: 'interactive', contentJson: {} }, text({ variant: 'example' }), text({ variant: 'self_check' }), text({ body: 'key points' })];
    expect(lessonPages(blocks)).toEqual([0, 0, 0, 0, 1, 2, 3, 4, 5, 5, 5]);
  });

  it('treats a continue block as a break that belongs to no page', () => {
    expect(lessonPages([text({ body: 'a' }), text({ variant: 'continue' }), text({ body: 'b' })])).toEqual([0, -1, 1]);
    expect(lessonPages([text({ variant: 'continue' }), text({ body: 'a' })])).toEqual([-1, 0]);
  });

  it('keeps a picture beside text on the same page as that text', () => {
    expect(lessonPages([text({ body: 'intro' }), image('left'), chunk(), image('right'), chunk()])).toEqual([0, 1, 1, 2, 2]);
  });

  it('leaves a stacked picture with the page it follows', () => {
    expect(lessonPages([chunk(), image(), chunk()])).toEqual([0, 0, 1]);
  });

  it('does not start a page at a self-check even though it has a heading', () => {
    expect(lessonPages([chunk(), text({ variant: 'self_check', heading: 'Check yourself' })])).toEqual([0, 0]);
  });
});
