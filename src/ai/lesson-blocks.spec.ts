import { lessonAsHtml, lessonBlocks, lessonText, sentenceCase, type StructuredLesson } from './lesson-blocks';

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
