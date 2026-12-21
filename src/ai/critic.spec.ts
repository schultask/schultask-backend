import { toCriticNotes } from './critic';

describe('toCriticNotes', () => {
  it('keeps notes about real lessons and drops the rest', () => {
    const raw = [{ lesson: 1, note: 'Too vague.' }, { lesson: 9, note: 'No such lesson.' }, { lesson: 0, note: 'Zero.' }, { lesson: 2, note: '   ' }, { lesson: '1', note: 'String number.' }, { note: 'No lesson.' }, null];
    expect(toCriticNotes(raw, 3)).toEqual([{ lessonNumber: 1, note: 'Too vague.' }]);
  });

  it('allows two notes for one lesson and at most eight in all', () => {
    expect(toCriticNotes([1, 2, 3].map((n) => ({ lesson: 1, note: `Note ${n}` })), 2)).toHaveLength(2);
    expect(toCriticNotes(Array.from({ length: 20 }, (_, i) => ({ lesson: (i % 10) + 1, note: `N${i}` })), 10)).toHaveLength(8);
  });

  it('cleans the text and returns nothing for bad input', () => {
    expect(toCriticNotes([{ lesson: 1, note: 'Use **plain**   words.' }], 1)[0].note).toBe('Use plain words.');
    expect(toCriticNotes('nope', 3)).toEqual([]);
  });
});
