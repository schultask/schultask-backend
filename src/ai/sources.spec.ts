import { toSources } from './sources';

describe('toSources', () => {
  it('gives the text and the named documents a course was written from', () => {
    expect(toSources([{ filename: 'a.txt', text: 'First.' }, { filename: 'b.txt', text: 'Second.' }])).toEqual({
      sourceText: 'First.\n\nSecond.',
      sourceDocs: [{ name: 'a.txt', text: 'First.' }, { name: 'b.txt', text: 'Second.' }],
    });
  });

  it('is empty for a course written from a brief alone', () => {
    expect(toSources([])).toEqual({ sourceText: '', sourceDocs: [] });
  });
});
