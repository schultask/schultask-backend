import { blockContentProblem, isUnfilledPlaceholder } from './block-content';

describe('blockContentProblem', () => {
  it('accepts empty and well formed interactive content', () => {
    expect(blockContentProblem('interactive', { kind: 'accordion', items: [] })).toBeNull();
    expect(blockContentProblem('interactive', { kind: 'accordion', items: [{ title: 'A', body: 'B' }] })).toBeNull();
    expect(blockContentProblem('interactive', { kind: 'flashcards', cards: [{ front: 'Q', back: 'A' }] })).toBeNull();
    expect(blockContentProblem('interactive', { kind: 'timeline', events: [{ date: '2024', title: 'T', body: 'B' }] })).toBeNull();
  });

  it('refuses an unknown kind, a wrong shape and text that is too long', () => {
    expect(blockContentProblem('interactive', { kind: 'carousel' })).not.toBeNull();
    expect(blockContentProblem('interactive', 'text')).not.toBeNull();
    expect(blockContentProblem('interactive', { kind: 'accordion', items: [{ title: 1, body: 'x' }] })).not.toBeNull();
    expect(blockContentProblem('interactive', { kind: 'accordion', items: [{ title: 'x'.repeat(201), body: '' }] })).not.toBeNull();
    expect(blockContentProblem('interactive', { kind: 'flashcards', cards: Array.from({ length: 51 }, () => ({ front: 'a', back: 'b' })) })).not.toBeNull();
  });

  it('checks image hotspots and leaves other image fields alone', () => {
    expect(blockContentProblem('image', { alt: 'x', caption: 'y' })).toBeNull();
    expect(blockContentProblem('image', { hotspots: [{ id: 'h1', x: 10, y: 90, title: 'T', body: 'B' }] })).toBeNull();
    expect(blockContentProblem('image', { hotspots: [{ id: 'h1', x: 101, y: 5, title: 'T', body: 'B' }] })).not.toBeNull();
    expect(blockContentProblem('image', { hotspots: [{ id: 'h1', x: '5', y: 5, title: 'T', body: 'B' }] })).not.toBeNull();
    expect(blockContentProblem('image', { hotspots: 'pins' })).not.toBeNull();
  });

  it('ignores types it has no rules for, and missing content', () => {
    expect(blockContentProblem('text', { body: '<p>x</p>' })).toBeNull();
    expect(blockContentProblem('interactive', undefined)).toBeNull();
  });

  it('checks a picture placeholder and knows when it is still unfilled', () => {
    expect(blockContentProblem('image', { placeholder: { ratio: '16:9', brief: 'An office' } })).toBeNull();
    expect(blockContentProblem('image', { placeholder: { ratio: '5:1', brief: 'x' } })).not.toBeNull();
    expect(blockContentProblem('image', { placeholder: { ratio: '1:1' } })).not.toBeNull();
    const json = { placeholder: { ratio: '1:1', brief: 'x' } };
    expect(isUnfilledPlaceholder({ type: 'image', contentKey: null, contentJson: json })).toBe(true);
    expect(isUnfilledPlaceholder({ type: 'image', contentKey: 'k', contentJson: json })).toBe(false);
    expect(isUnfilledPlaceholder({ type: 'image', contentKey: null, contentJson: { alt: 'a' } })).toBe(false);
    expect(isUnfilledPlaceholder({ type: 'text', contentKey: null, contentJson: json })).toBe(false);
  });

  it('accepts a practice story that is text and refuses one that is not', () => {
    expect(blockContentProblem('practice', { scenario: 'Sam must choose.', questions: [] })).toBeNull();
    expect(blockContentProblem('practice', { scenario: 5, questions: [] })).not.toBeNull();
    expect(blockContentProblem('practice', { scenario: 'x'.repeat(1001), questions: [] })).not.toBeNull();
  });
});
