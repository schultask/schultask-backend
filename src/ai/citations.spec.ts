import { findCitation } from './citations';

const docs = [
  { name: 'Fire policy.pdf', text: 'All exits must stay clear at all times.\nStaff   report blocked exits to the\nfire warden within one hour.' },
  { name: 'IT rules.docx', text: 'Passwords need at least 14 characters. Share nothing by email.' },
];

describe('findCitation', () => {
  it('finds a quote in the document it came from, ignoring spacing, case and line breaks', () => {
    expect(findCitation('staff report blocked exits to the fire warden within one hour.', docs)).toEqual({ document: 'Fire policy.pdf', quote: 'staff report blocked exits to the fire warden within one hour.' });
    expect(findCitation('PASSWORDS NEED AT LEAST 14 CHARACTERS.', docs)?.document).toBe('IT rules.docx');
  });

  it('refuses a quote that is not in any document', () => {
    expect(findCitation('Staff must report blocked exits within two hours of the incident.', docs)).toBeNull();
  });

  it('refuses a quote too short to prove anything, and bad input', () => {
    expect(findCitation('All exits', docs)).toBeNull();
    expect(findCitation('', docs)).toBeNull();
    expect(findCitation(undefined, docs)).toBeNull();
    expect(findCitation('All exits must stay clear at all times.', [])).toBeNull();
  });

  it('accepts a quote cut off before the end of its sentence, and a short but real one', () => {
    expect(findCitation('Staff report blocked exits to the fire warden.', [{ name: 'A', text: 'Staff report blocked exits to the fire warden within one hour.' }])).not.toBeNull();
    expect(findCitation('Nobody uses the lift.', [{ name: 'A', text: 'Leave by the nearest exit. Nobody uses the lift.' }])).not.toBeNull();
  });

  it('treats curly quotes like straight ones', () => {
    expect(findCitation('The \u201cfire warden\u2019s\u201d list is kept at reception desk.', [{ name: 'A', text: 'The "fire warden\'s" list is kept at reception desk.' }])).not.toBeNull();
  });
});
