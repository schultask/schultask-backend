import { addMonths } from './add-months';

describe('addMonths', () => {
  const iso = (d: Date) => d.toISOString().slice(0, 10);

  it('adds a year to a completion date', () => {
    expect(iso(addMonths(new Date('2026-03-15T10:00:00Z'), 12))).toBe('2027-03-15');
  });

  it('lands on the last day when the day does not exist in the target month', () => {
    expect(iso(addMonths(new Date('2026-01-31T10:00:00Z'), 1))).toBe('2026-02-28');
    expect(iso(addMonths(new Date('2024-01-31T10:00:00Z'), 1))).toBe('2024-02-29');
  });

  it('crosses a year end', () => {
    expect(iso(addMonths(new Date('2026-11-30T10:00:00Z'), 3))).toBe('2027-02-28');
  });
});
