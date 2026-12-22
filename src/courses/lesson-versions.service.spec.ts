import { hasContent, previewOf } from './lesson-versions.service';

const text = (body: string) => ({ type: 'text', contentJson: { body }, contentKey: null, contentUrl: null });

describe('lesson versions', () => {
  it('does not keep a lesson that only holds the empty placeholder block', () => {
    expect(hasContent([text('')])).toBe(false);
    expect(hasContent([text('<p> </p>')])).toBe(false);
  });

  it('keeps a lesson with written text or any other block', () => {
    expect(hasContent([text('<p>Hello</p>')])).toBe(true);
    expect(hasContent([text(''), { type: 'quiz', contentJson: {}, contentKey: null, contentUrl: null }])).toBe(true);
  });

  it('shows the first text of a version as its preview', () => {
    const blocks = [
      { type: 'image', contentUrl: null, contentKey: 'k', contentJson: {}, sortOrder: 0 },
      { type: 'text', contentUrl: null, contentKey: null, contentJson: { body: '<h2>Exits</h2><p>Keep   them clear.</p>' }, sortOrder: 1 },
    ];
    expect(previewOf(blocks)).toBe('Exits Keep them clear.');
  });
});
