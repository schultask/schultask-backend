import { CourseTree } from '../assignments/learner-course';
import { qualityChecks } from './quality-checks';

const words = (n: number) => `<p>${Array(n).fill('word').join(' ')}</p>`;
let order = 0;
const block = (type: string, contentJson: unknown, extra: Record<string, unknown> = {}) => ({ id: `b${order}`, type, contentJson, contentKey: null, sortOrder: order++, ...extra });
const course = (...blocks: ReturnType<typeof block>[]) =>
  ({ aiGenerated: false, modules: [{ lessons: [{ id: 'l1', title: 'Fire', reviewedAt: null, blocks }] }] }) as unknown as CourseTree;
const ids = (tree: CourseTree) => qualityChecks(tree).filter((c) => c.severity === 'warning').map((c) => c.id.replace('_l1', ''));
const goal = () => block('text', { variant: 'callout', body: 'Goal' });
const practice = () => block('practice', { questions: [] });

describe('lesson design checks', () => {
  beforeEach(() => (order = 0));

  it('is quiet about a lesson with a goal, short text and something to do', () => {
    expect(ids(course(goal(), block('text', { body: words(60) }), practice()))).toEqual([]);
  });

  it('warns when there is no goal box', () => {
    expect(ids(course(block('text', { body: words(20) }), practice()))).toEqual(['chk_goal']);
  });

  it('warns when plain text runs on past 120 words, and a picture or other block ends the run', () => {
    expect(ids(course(goal(), block('text', { body: words(70) }), block('text', { body: words(70) }), practice()))).toContain('chk_run');
    expect(ids(course(goal(), block('text', { body: words(70) }), block('image', { placeholder: { ratio: '4:3', brief: 'x' } }), block('text', { body: words(70) }), practice()))).not.toContain('chk_run');
  });

  it('warns about an uploaded picture without alt text but not one that has it', () => {
    const base = [goal(), block('text', { body: words(20) }), practice()];
    expect(ids(course(...base, block('image', { alt: '' }, { contentKey: 'k' })))).toContain('chk_alt');
    expect(ids(course(...base, block('image', { alt: 'A desk' }, { contentKey: 'k' })))).not.toContain('chk_alt');
  });

  it('warns when the lesson is only reading', () => {
    expect(ids(course(goal(), block('text', { body: words(20) })))).toEqual(['chk_active']);
  });

  it('skips lessons with no text, such as a quiz or a video', () => {
    expect(ids(course(block('video', null)))).toEqual([]);
  });
});

describe('untested lesson checks', () => {
  const reading = (id: string, extra: unknown[] = []) => ({ id, title: `Lesson ${id}`, reviewedAt: null, blocks: [block('text', { variant: 'callout', body: 'Goal' }), block('text', { body: words(20) }), block('practice', { questions: [] }), ...extra] });
  const quiz = (questions: unknown[]) => ({ id: 'q', title: 'Final quiz', reviewedAt: null, blocks: [block('quiz', { questions })] });
  const tree = (...lessons: unknown[]) => ({ aiGenerated: false, modules: [{ lessons }] }) as unknown as CourseTree;
  const untested = (t: CourseTree) => qualityChecks(t).filter((c) => c.id.startsWith('chk_untested')).map((c) => c.lessonId);
  const q = (lessonId?: string) => ({ id: 'q1', prompt: 'Q?', options: [{ id: 'a', text: 'A' }], correctOptionId: 'a', ...(lessonId ? { lessonId } : {}) });

  it('names a lesson that no quiz question tests', () => {
    expect(untested(tree(reading('a'), reading('b'), quiz([q('a')])))).toEqual(['b']);
  });

  it('counts a practice block with questions as a test of its own lesson', () => {
    const own = reading('b', [block('practice', { questions: [q()] })]);
    expect(untested(tree(reading('a'), own, quiz([q('a')])))).toEqual([]);
  });

  it('says nothing when no question names its lesson, since it cannot tell', () => {
    expect(untested(tree(reading('a'), reading('b'), quiz([q()])))).toEqual([]);
  });

  it('does not ask for a test of the quiz lesson itself', () => {
    expect(untested(tree(reading('a'), quiz([q('a')])))).toEqual([]);
  });
});

describe('AI reviewer notes', () => {
  const lesson = (patch: Record<string, unknown>) => ({ id: 'r', title: 'Passwords', reviewedAt: null, aiNotes: null, blocks: [block('text', { variant: 'callout', body: 'Goal' }), block('text', { body: words(20) }), block('practice', { questions: [] })], ...patch });
  const notes = (l: unknown) => qualityChecks(({ aiGenerated: false, modules: [{ lessons: [l] }] }) as unknown as CourseTree).filter((c) => c.id.startsWith('chk_review'));

  it('shows each note as a warning on its lesson', () => {
    const found = notes(lesson({ aiNotes: ['Claim has no source.', 'Too long.'] }));
    expect(found.map((c) => c.message)).toEqual(['AI review of "Passwords": Claim has no source.', 'AI review of "Passwords": Too long.']);
    expect(found.every((c) => c.severity === 'warning' && c.lessonId === 'r')).toBe(true);
  });

  it('hides the notes once a person has edited the lesson, and ignores bad data', () => {
    expect(notes(lesson({ aiNotes: ['x'], reviewedAt: new Date() }))).toEqual([]);
    expect(notes(lesson({ aiNotes: 'text' }))).toEqual([]);
    expect(notes(lesson({ aiNotes: [1, ' ', null] }))).toEqual([]);
  });
});

describe('unsourced part checks', () => {
  const part = (extra: Record<string, unknown>) => block('text', { heading: 'Part', body: words(40), ...extra });
  const lesson = (...parts: unknown[]) => ({ id: 's', title: 'Fire exits', reviewedAt: null, blocks: [block('text', { variant: 'callout', body: 'Goal' }), ...parts, block('practice', { questions: [] })] });
  const found = (l: unknown) => qualityChecks(({ aiGenerated: false, modules: [{ lessons: [l] }] }) as unknown as CourseTree).filter((c) => c.id.startsWith('chk_unsourced'));

  it('counts the parts the document does not back', () => {
    const c = found(lesson(part({ source: { document: 'A', quote: 'q' } }), part({ unsourced: true }), part({ unsourced: true })));
    expect(c).toHaveLength(1);
    expect(c[0].message).toContain('2 of 3 parts');
  });

  it('says nothing when every part is backed, or when there was no document', () => {
    expect(found(lesson(part({ source: { document: 'A', quote: 'q' } })))).toEqual([]);
    expect(found(lesson(part({})))).toEqual([]);
  });
});
