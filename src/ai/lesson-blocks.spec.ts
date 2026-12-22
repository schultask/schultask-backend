import { draftLesson, draftProblems, lessonAsHtml, lessonBlocks, lessonText, sentenceCase, type StructuredLesson } from './lesson-blocks';
import { stubQuestions } from './questions';

const lesson = (patch: Partial<StructuredLesson> = {}): StructuredLesson => ({
  goal: 'Spot a high-risk system.',
  scenario: 'A team buys a CV screening tool.',
  chunks: [
    { heading: 'What is high risk', bodyHtml: '<p>Systems that <strong>decide</strong> about people.</p><script>alert(1)</script>' },
    { heading: 'Why it matters', bodyHtml: '<ul><li>Fines</li></ul>' },
  ],
  example: { title: 'CV tool', text: 'The tool ranks applicants, so it is high risk.' },
  selfCheck: { prompt: 'Is a spam filter high risk?', answer: 'No.' },
  takeaways: ['Check the use', 'Document it'],
  terms: [{ front: 'High risk', back: 'Needs strict duties' }, { front: 'Provider', back: 'Builds the system' }],
  estimatedMinutes: 5,
  ...patch,
});

describe('lessonBlocks', () => {
  it('writes the parts in learning order as separate blocks', () => {
    const blocks = lessonBlocks(lesson());
    const kinds = blocks.map((b) => String(b.contentJson.variant ?? b.contentJson.kind ?? (b.contentJson.heading ? 'chunk' : 'text')));
    expect(kinds).toEqual(['callout', 'text', 'chunk', 'chunk', 'example', 'flashcards', 'self_check', 'chunk']);
    expect(blocks[5].type).toBe('interactive');
  });

  it('gives every chunk a heading for the "On this page" list and strips unsafe html', () => {
    const chunk = lessonBlocks(lesson())[2].contentJson as { heading: string; body: string };
    expect(chunk.heading).toBe('What is high risk');
    expect(chunk.body).toContain('<h3>What is high risk</h3>');
    expect(chunk.body).not.toContain('script');
    expect(chunk.body).toContain('<strong>decide</strong>');
  });

  it('keeps flashcards only when there are at least two usable terms', () => {
    expect(lessonBlocks(lesson({ terms: [] })).some((b) => b.type === 'interactive')).toBe(false);
    expect(lessonBlocks(lesson({ terms: [{ front: 'One', back: 'Only' }] })).some((b) => b.type === 'interactive')).toBe(false);
  });

  it('leaves out empty optional parts but refuses a lesson with no chunks', () => {
    const slim = lessonBlocks(lesson({ goal: '', scenario: '', example: { title: '', text: '' }, selfCheck: { prompt: '', answer: '' }, takeaways: [], terms: [] }));
    expect(slim).toHaveLength(2);
    expect(() => lessonBlocks(lesson({ chunks: [] }))).toThrow('empty lesson');
    expect(() => lessonBlocks(lesson({ chunks: [{ heading: '', bodyHtml: '<p>x</p>' }] }))).toThrow('empty lesson');
  });

  it('escapes text that is shown as html and survives malformed model output', () => {
    const blocks = lessonBlocks(lesson({ takeaways: ['Use <b>care</b> & check'] }));
    expect(JSON.stringify(blocks.at(-1))).toContain('Use care &amp; check');
    expect(() => lessonBlocks({ chunks: [{ heading: 'A', bodyHtml: '<p>b</p>' }] } as unknown as StructuredLesson)).not.toThrow();
  });

  it('removes Markdown marks the model wrote anyway', () => {
    const blocks = lessonBlocks(lesson({ goal: 'Spot a **high-risk** system.', chunks: [{ heading: 'A', bodyHtml: '<p>The **EU AI Act** applies.</p>' }], selfCheck: { prompt: 'What is **risk**?', answer: 'Harm.' } }));
    const text = JSON.stringify(blocks);
    expect(text).not.toContain('**');
    expect(text).toContain('<strong>EU AI Act</strong>');
    expect(text).toContain('Spot a high-risk system.');
  });

  it('yields plain text for the quiz and one html body for the single block action', () => {
    const blocks = lessonBlocks(lesson());
    expect(lessonText(blocks)).toContain('Systems that decide about people');
    expect(lessonText(blocks)).not.toContain('<');
    const html = lessonAsHtml(blocks);
    expect(html).toContain('<h3>CV tool</h3>');
    expect(html).toContain('Check yourself');
  });

  it('adds an accordion or a timeline the learner opens, and skips a thin one', () => {
    const base = lessonBlocks(lesson({ explore: { kind: 'accordion', items: [{ title: 'A', body: 'one', date: '' }, { title: 'B', body: 'two', date: '' }] } }));
    expect(base.find((b) => b.type === 'interactive')?.contentJson).toEqual({ kind: 'accordion', items: [{ title: 'A', body: 'one' }, { title: 'B', body: 'two' }] });
    const line = lessonBlocks(lesson({ explore: { kind: 'timeline', items: [{ title: 'A', body: 'one', date: '' }, { title: 'B', body: 'two', date: 'Day 2' }] } }));
    expect(line.find((b) => b.type === 'interactive')?.contentJson).toMatchObject({ kind: 'timeline', events: [{ date: '1' }, { date: 'Day 2' }] });
    expect(lessonBlocks(lesson({ explore: { kind: 'accordion', items: [{ title: 'A', body: 'one', date: '' }] } })).some((b) => b.type === 'interactive' && b.contentJson.kind === 'accordion')).toBe(false);
  });

  it('adds a practice block after the teaching parts and keeps only questions that hold together', () => {
    const empty = { options: [], correct: [], pairs: [], answers: [], explanation: 'Why.', topic: 'T' };
    const blocks = lessonBlocks(
      lesson({ practice: [{ ...empty, type: 'single', prompt: 'Q?', options: ['A', 'B'], correct: [1] }, { ...empty, type: 'single', prompt: 'Broken', options: ['A'], correct: [] }] }),
    );
    const types = blocks.map((b) => b.type);
    expect(types.filter((t) => t === 'practice')).toHaveLength(1);
    const practice = blocks.find((b) => b.type === 'practice')!;
    expect((practice.contentJson.questions as unknown[]).length).toBe(1);
    expect(types.indexOf('practice')).toBeGreaterThan(blocks.findIndex((b) => b.contentJson.heading));
    expect(lessonBlocks(lesson()).some((b) => b.type === 'practice')).toBe(false);
  });

  it('adds picture placeholders, the banner first and the others after their part', () => {
    const blocks = lessonBlocks(
      lesson({
        images: [
          { position: 2, ratio: '4:3', brief: 'A desk with a laptop', caption: 'A desk' },
          { position: 0, ratio: '16:9', brief: 'An office', caption: 'Our office' },
          { position: 1, ratio: 'wide', brief: '', caption: 'No brief, dropped' },
        ],
      }),
    );
    expect(blocks[0]).toMatchObject({ type: 'image', contentJson: { placeholder: { ratio: '16:9', brief: 'An office' }, caption: 'Our office', size: 'full' } });
    const images = blocks.filter((b) => b.type === 'image');
    expect(images).toHaveLength(2);
    const second = blocks.findIndex((b) => b === images[1]);
    expect(blocks[second + 1].contentJson.heading).toBeDefined();
    expect(images[1].contentJson.layout).toBe('right');
    expect((images[1].contentJson.placeholder as { ratio: string }).ratio).toBe('4:3');
  });

  it('adds a statement, makes the banner a hero and only keeps steps when there are at least three', () => {
    const three = [1, 2, 3].map((n) => ({ title: `Step ${n}`, body: `Do ${n}` }));
    const blocks = lessonBlocks(lesson({ statement: 'Keep exits clear.', steps: three, images: [{ position: 0, ratio: '16:9', brief: 'An office', caption: 'c' }] }));
    expect(blocks.find((b) => b.contentJson.variant === 'statement')?.contentJson.body).toBe('<p>Keep exits clear.</p>');
    expect(blocks[0].contentJson.role).toBe('hero');
    expect(blocks.find((b) => b.contentJson.variant === 'steps')?.contentJson.items).toHaveLength(3);
    expect(lessonBlocks(lesson({ steps: three.slice(0, 2) })).some((b) => b.contentJson.variant === 'steps')).toBe(false);
  });

  it('puts the story of a named person in front of the practice questions', () => {
    const empty = { options: [], correct: [], pairs: [], answers: [], explanation: 'Why.', topic: 'T' };
    const blocks = lessonBlocks(lesson({ practiceStory: 'Sam sees a blocked exit.', practice: [{ ...empty, type: 'single', prompt: 'What should Sam do?', options: ['A', 'B'], correct: [1] }] }));
    expect(blocks.find((b) => b.type === 'practice')?.contentJson.scenario).toBe('Sam sees a blocked exit.');
  });

  it('writes the key statement in sentence case', () => {
    expect(sentenceCase('ACTIVE LISTENING IS KEY.')).toBe('Active listening is key.');
    expect(sentenceCase('beware of public wi-fi.')).toBe('Beware of public wi-fi.');
    expect(sentenceCase('Keep Wi-Fi OFF.')).toBe('Keep Wi-Fi OFF.');
  });
});

const words = (n: number) => `<p>${Array(n).fill('word').join(' ')}</p>`;
const good = (patch: Partial<StructuredLesson> = {}): StructuredLesson =>
  lesson({
    statement: 'Check how a system is used.',
    chunks: [1, 2, 3].map((n) => ({ heading: `Part ${n}`, bodyHtml: words(70) })),
    practice: stubQuestions(2),
    ...patch,
  });

describe('draftProblems', () => {
  const problems = (l: StructuredLesson) => draftProblems('Lesson', l, lessonBlocks(l));

  it('finds nothing wrong with a lesson that follows the prompt', () => {
    expect(problems(good())).toEqual([]);
  });

  it('names each rule the lesson broke, so the model can fix it', () => {
    const found = problems(good({ goal: '', statement: '', practice: [], chunks: [{ heading: 'One', bodyHtml: words(10) }] }));
    expect(found).toEqual(expect.arrayContaining([expect.stringContaining('three chunks'), expect.stringContaining('"One" has 10 words'), expect.stringContaining('statement'), expect.stringContaining('two practice questions'), expect.stringContaining('goal box')]));
  });
});

describe('draftLesson', () => {
  it('keeps the first draft when it has no problems and asks only once', async () => {
    const write = jest.fn().mockResolvedValue(good());
    const out = await draftLesson('Lesson', write);
    expect(write).toHaveBeenCalledTimes(1);
    expect(out.blocks.length).toBeGreaterThan(0);
  });

  it('asks again with the problems named and keeps the better draft', async () => {
    const write = jest.fn().mockResolvedValueOnce(good({ statement: '' })).mockResolvedValueOnce(good());
    const out = await draftLesson('Lesson', write);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][0]).toEqual([expect.stringContaining('statement')]);
    expect(out.lesson.statement).toBeTruthy();
  });

  it('keeps the first draft when the second is worse', async () => {
    const write = jest.fn().mockResolvedValueOnce(good({ statement: '' })).mockResolvedValueOnce(good({ statement: '', practice: [] }));
    const out = await draftLesson('Lesson', write);
    expect(out.blocks.some((b) => b.type === 'practice')).toBe(true);
  });

  it('retries a lesson with no usable parts, and throws when the retry has none either', async () => {
    const empty = good({ chunks: [] });
    await expect(draftLesson('Lesson', jest.fn().mockResolvedValue(empty))).rejects.toThrow('empty lesson');
    const write = jest.fn().mockResolvedValueOnce(empty).mockResolvedValueOnce(good());
    expect((await draftLesson('Lesson', write)).blocks.length).toBeGreaterThan(0);
  });

  it('does not retry when the model call itself fails', async () => {
    const write = jest.fn().mockRejectedValue(new Error('network'));
    await expect(draftLesson('Lesson', write)).rejects.toThrow('network');
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe('source citations', () => {
  const docs = [{ name: 'Fire policy.pdf', text: 'All exits must stay clear at all times. Report blocked exits to the fire warden.' }];
  const withQuotes = (...quotes: string[]) => good({ chunks: quotes.map((sourceQuote, i) => ({ heading: `Part ${i + 1}`, bodyHtml: words(70), sourceQuote })) });
  const parts = (l: StructuredLesson) => lessonBlocks(l, docs).filter((b) => String(b.contentJson.heading ?? '').startsWith('Part')).map((b) => b.contentJson);

  it('keeps a quote that is really in the document and names the document', () => {
    expect(parts(withQuotes('All exits must stay clear at all times.'))[0]).toMatchObject({ source: { document: 'Fire policy.pdf', quote: 'All exits must stay clear at all times.' } });
  });

  it('marks a part whose quote is made up, or missing, as not backed', () => {
    const found = parts(withQuotes('Fire doors must be locked after six in the evening.', ''));
    expect(found.every((p) => p.unsourced === true && !('source' in p))).toBe(true);
  });

  it('adds nothing when there is no source document', () => {
    const plain = lessonBlocks(withQuotes('All exits must stay clear at all times.')).map((b) => b.contentJson);
    expect(plain.some((p) => 'source' in p || 'unsourced' in p)).toBe(false);
  });

  it('asks for a rewrite when too many parts are not backed, and keeps the draft that is better backed', async () => {
    const bad = withQuotes('made up sentence that is not there', 'another one that is not there', 'All exits must stay clear at all times.');
    const better = withQuotes('All exits must stay clear at all times.', 'Report blocked exits to the fire warden.', 'All exits must stay clear at all times.');
    const write = jest.fn().mockResolvedValueOnce(bad).mockResolvedValueOnce(better);
    const out = await draftLesson('Lesson', write, docs);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][0][0]).toContain('sourceQuote');
    expect(out.blocks.filter((b) => 'unsourced' in b.contentJson)).toHaveLength(0);
  });
});
