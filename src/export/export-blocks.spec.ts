import { exportBlock, exportLessonBlocks, ExportAsset } from './export-blocks';

const row = (type: string, contentJson: unknown = null, extra: Partial<{ contentUrl: string; contentKey: string }> = {}) => ({
  id: 'b1',
  type,
  contentUrl: extra.contentUrl ?? null,
  contentKey: extra.contentKey ?? null,
  contentJson,
});

describe('exportLessonBlocks', () => {
  it('points a hotspot question at the file of its image block', () => {
    const assets: ExportAsset[] = [];
    const image = { ...row('image', {}, { contentKey: 'k/p.png' }), id: 'img' };
    const quiz = { ...row('quiz', { questions: [{ id: 'q', type: 'hotspot', imageBlockId: 'img', regions: [] }, { id: 'r', type: 'single', options: [] }] }), id: 'quiz' };
    const out = exportLessonBlocks([quiz, image], assets);
    const questions = out[0].questions as Record<string, unknown>[];
    expect(questions[0].imageAssetPath).toBe('assets/img/p.png');
    expect(questions[1]).not.toHaveProperty('imageAssetPath');
  });
});

describe('exportBlock', () => {
  it('carries an image with its options, hotspots and file', () => {
    const assets: ExportAsset[] = [];
    const out = exportBlock(row('image', { alt: 'Map', caption: 'Fig 1', size: 'medium', align: 'center', hotspots: [{ id: 'h1', x: 5, y: 6, title: 'T', body: 'B' }] }, { contentKey: 'lessons/l1/blocks/b1/abc-map.png' }), assets);
    expect(out).toMatchObject({ type: 'image', assetPath: 'assets/b1/abc-map.png', alt: 'Map', caption: 'Fig 1', hotspots: [{ id: 'h1' }] });
    expect(assets).toEqual([{ key: 'lessons/l1/blocks/b1/abc-map.png', name: 'assets/b1/abc-map.png' }]);
  });

  it('carries audio files, acknowledgement text and interactive content', () => {
    const assets: ExportAsset[] = [];
    expect(exportBlock(row('audio', null, { contentKey: 'k/a.mp3' }), assets)).toMatchObject({ assetPath: 'assets/b1/a.mp3' });
    expect(exportBlock(row('acknowledgement', { text: 'I agree' }), assets)).toMatchObject({ text: 'I agree' });
    expect(exportBlock(row('interactive', { kind: 'accordion', items: [{ title: 'A', body: 'B' }] }), assets)).toMatchObject({ content: { kind: 'accordion' } });
  });

  it('keeps the fields of text variants such as a self-check', () => {
    expect(exportBlock(row('text', { variant: 'self_check', prompt: 'Q?', answer: 'A.' }), [])).toMatchObject({ variant: 'self_check', prompt: 'Q?', answer: 'A.' });
    expect(exportBlock(row('text', { variant: 'callout', label: 'Note', body: 'Mind this' }), [])).toMatchObject({ variant: 'callout', label: 'Note', body: 'Mind this' });
  });

  it('links out for embeds and files, and survives empty content', () => {
    expect(exportBlock(row('embed', null, { contentUrl: 'https://www.youtube.com/embed/x' }), [])).toMatchObject({ contentUrl: 'https://www.youtube.com/embed/x' });
    expect(exportBlock(row('text', null), [])).toMatchObject({ body: '' });
    expect(exportBlock(row('quiz', {}), [])).toMatchObject({ questions: [] });
  });

  it('exports a practice block with its questions and no pass mark', () => {
    const out = exportBlock(row('practice', { questions: [{ id: 'q1', type: 'single', prompt: 'P', options: [], correctOptionId: 'a' }] }), []);
    expect(out).toMatchObject({ type: 'practice', questions: [{ id: 'q1' }] });
    expect(out.passingScorePct).toBeUndefined();
  });

  it('leaves out a picture nobody added yet and keeps one that was uploaded', () => {
    const pending = { ...row('image', { placeholder: { ratio: '16:9', brief: 'An office' } }), id: 'pending' };
    const filled = { ...row('image', { placeholder: { ratio: '16:9', brief: 'An office' } }, { contentKey: 'org/pic.png' }), id: 'filled' };
    const out = exportLessonBlocks([pending, filled], []);
    expect(out.map((b) => b.id)).toEqual(['filled']);
  });

  it('keeps the fields of statement, quote and steps blocks and the hero role of an image', () => {
    expect(exportBlock(row('text', { variant: 'statement', body: '<p>Big idea</p>' }), [])).toMatchObject({ variant: 'statement', body: '<p>Big idea</p>' });
    expect(exportBlock(row('text', { variant: 'quote', body: '<p>Q</p>', label: 'Ada' }), [])).toMatchObject({ variant: 'quote', label: 'Ada' });
    expect(exportBlock(row('text', { variant: 'steps', items: [{ title: 'A', body: 'a' }] }), [])).toMatchObject({ variant: 'steps', items: [{ title: 'A', body: 'a' }] });
    expect(exportBlock(row('image', { role: 'hero' }, { contentKey: 'k' }), [])).toMatchObject({ role: 'hero' });
  });

  it('keeps the story of a practice block and the label of a continue block', () => {
    expect(exportBlock(row('practice', { scenario: 'Sam must choose.', questions: [] }), [])).toMatchObject({ scenario: 'Sam must choose.' });
    expect(exportBlock(row('text', { variant: 'continue', label: 'Next' }), [])).toMatchObject({ variant: 'continue', label: 'Next' });
  });

  it('gives every block its page and keeps the layout of a picture', () => {
    const blocks = [
      { ...row('text', { body: 'intro' }), id: 'a' },
      { ...row('image', { layout: 'left' }, { contentKey: 'k' }), id: 'b' },
      { ...row('text', { heading: 'Part', body: 'x' }), id: 'c' },
      { ...row('text', { variant: 'continue' }), id: 'd' },
      { ...row('text', { body: 'end' }), id: 'e' },
    ];
    const out = exportLessonBlocks(blocks, []);
    expect(out.map((b) => b.page)).toEqual([0, 1, 1, -1, 2]);
    expect(out[1]).toMatchObject({ layout: 'left' });
  });
});
