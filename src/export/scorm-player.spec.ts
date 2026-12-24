import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { JSDOM } from 'jsdom';
import { ExportService } from './export.service';
import type { CoursesService } from '../courses/courses.service';
import type { StorageService } from '../storage/storage.service';
import type { AppAbility } from '../casl/casl-ability.factory';

// Runs the player exactly as it ships: the real export builds the zip, and the files in it run in a
// DOM against a stand-in for the LMS's SCORM 1.2 API.

jest.setTimeout(60_000);

const uuid = (seed: string) => createHash('md5').update(seed).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

type Block = { id: string; type: string; contentUrl: null; contentKey: null; contentJson: unknown };
type Lesson = { id: string; title: string; blocks: Block[] };

const block = (name: string, type: string, contentJson: unknown): Block => ({ id: uuid(name), type, contentUrl: null, contentKey: null, contentJson });
const question = (id: string) => ({ id, type: 'single', prompt: id, options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], correctOptionId: 'b' });
const quiz = (name: string, extra: { passingScorePct?: number; maxAttempts?: number } = {}, questions: unknown[] = [question('q1'), question('q2')]) =>
  block(name, 'quiz', { questions, ...extra });
const ack = (name: string) => block(name, 'acknowledgement', { text: 'I will lock my screen' });
const text = (name: string) => block(name, 'text', { body: 'Read me' });
const lesson = (name: string, ...blocks: Block[]): Lesson => ({ id: uuid(name), title: name, blocks });

const dirs: string[] = [];
afterAll(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

async function exportPackage(lessons: Lesson[]): Promise<string> {
  const course = { id: uuid('course'), title: 'Safety', description: null, modules: [{ id: uuid('module'), title: 'M', lessons }] };
  const service = new ExportService({ findOne: async () => course } as unknown as CoursesService, {} as StorageService);
  const { archive } = await service.buildScorm12Package({} as AppAbility, course.id);
  const chunks: Buffer[] = [];
  await new Promise((resolve, reject) => {
    archive.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', resolve).on('error', reject);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorm-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'package.zip'), Buffer.concat(chunks));
  execFileSync('unzip', ['-q', 'package.zip'], { cwd: dir });
  return dir;
}

// One learner's record in the LMS. It refuses what a SCORM 1.2 LMS refuses.
class LmsRecord {
  data: Record<string, string> = { 'cmi.core.lesson_status': 'not attempted', 'cmi.suspend_data': '' };
  statusWrites: string[] = [];
  refused: string[] = [];
  private open = false;
  private error = '0';

  get status() {
    return this.data['cmi.core.lesson_status'];
  }

  api = {
    LMSInitialize: () => {
      this.open = true;
      return 'true';
    },
    LMSFinish: () => {
      this.open = false;
      return 'true';
    },
    LMSGetValue: (key: string) => this.data[key] ?? '',
    LMSSetValue: (key: string, value: string) => {
      const badStatus = key === 'cmi.core.lesson_status' && !['passed', 'completed', 'failed', 'incomplete', 'browsed'].includes(value);
      const tooLong = key === 'cmi.suspend_data' && value.length > 4096;
      if (!this.open || badStatus || tooLong) {
        this.refused.push(`${key}=${value.slice(0, 40)}`);
        this.error = '405';
        return 'false';
      }
      this.error = '0';
      this.data[key] = value;
      if (key === 'cmi.core.lesson_status') this.statusWrites.push(value);
      return 'true';
    },
    LMSCommit: () => 'true',
    LMSGetLastError: () => this.error,
    LMSGetErrorString: () => '',
    LMSGetDiagnostic: () => '',
  };
}

// The localStorage of one browser. Everyone who uses that browser gets the same one.
function browserStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

function launch(dir: string, record: LmsRecord, storage = browserStorage()) {
  const read = (name: string) => fs.readFileSync(path.join(dir, name), 'utf8');
  const html = read('index.html');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://lms.test/sco/index.html' });
  const window = dom.window;
  Object.defineProperty(window, 'localStorage', { value: storage });
  Object.assign(window, { API: record.api });
  for (const [, src] of html.matchAll(/<script src="([^"]+)"/g)) window.eval(read(src));

  const all = (selector: string) => Array.from(window.document.querySelectorAll<HTMLElement>(selector));
  const click = (selector: string, index = 0) => {
    const element = all(selector)[index];
    if (!element) throw new Error(`Nothing to click: ${selector}`);
    element.click();
  };
  return {
    all,
    click,
    text: () => window.document.querySelector('.st-main')?.textContent ?? '',
    openLesson: (index: number) => click('.st-lesson-btn', index),
    // Answers the quiz on screen with `right` correct answers out of its two questions.
    submitQuiz: (right: 0 | 1 | 2, formIndex = 0) => {
      const form = all('.quiz-form')[formIndex];
      const names = [...new Set(Array.from(form.querySelectorAll('input'), (input) => input.name))];
      names.forEach((name, i) => form.querySelector<HTMLInputElement>(`input[name="${name}"][value="${i < right ? 'b' : 'a'}"]`)!.click());
      form.querySelector('button')!.click();
    },
    markComplete: () => click('#mark-complete'),
    close: () => {
      window.dispatchEvent(new window.Event('beforeunload'));
      window.close();
    },
  };
}

describe('exported SCORM 1.2 player', () => {
  let oneQuiz: string;
  beforeAll(async () => {
    oneQuiz = await exportPackage([lesson('check', quiz('final', { passingScorePct: 50 }))]);
  });

  it('reports a quiz below the pass mark as failed, never as completed', () => {
    const anna = new LmsRecord();
    const sco = launch(oneQuiz, anna);
    sco.submitQuiz(0);
    sco.markComplete();
    sco.close();

    expect(anna.statusWrites).not.toContain('completed');
    expect(anna.statusWrites).not.toContain('passed');
    expect(anna.status).toBe('failed');
    expect(anna.data['cmi.core.score.raw']).toBe('0');
  });

  it('reports a score at the pass mark as passed', () => {
    const anna = new LmsRecord();
    const sco = launch(oneQuiz, anna);
    sco.submitQuiz(1);
    sco.markComplete();
    sco.close();

    expect(anna.status).toBe('passed');
    expect(anna.data['cmi.core.score.raw']).toBe('50');
  });

  it('reports failed when one quiz is below its mark, even if the average is high', async () => {
    const dir = await exportPackage([lesson('one', quiz('easy', { passingScorePct: 50 })), lesson('two', quiz('strict', { passingScorePct: 80 }))]);
    const anna = new LmsRecord();
    const sco = launch(dir, anna);
    sco.submitQuiz(2);
    sco.markComplete();
    sco.openLesson(1);
    sco.submitQuiz(1);
    sco.markComplete();
    sco.close();

    expect(anna.status).toBe('failed');
  });

  it('reports a course with nothing to grade as completed', async () => {
    const dir = await exportPackage([
      lesson('read', text('t')),
      lesson('opinion', quiz('survey', { passingScorePct: 80 }, [{ id: 'q1', type: 'survey', prompt: 'How was it?', options: [{ id: 'a', text: 'Good' }] }])),
    ]);
    const anna = new LmsRecord();
    const sco = launch(dir, anna);
    sco.markComplete();
    sco.openLesson(1);
    sco.submitQuiz(0);
    sco.markComplete();
    sco.close();

    expect(anna.status).toBe('completed');
  });

  it('gives the next learner in the same browser none of the progress', () => {
    const shared = browserStorage();
    const anna = new LmsRecord();
    const first = launch(oneQuiz, anna, shared);
    first.submitQuiz(2);
    first.markComplete();
    first.close();

    const bernd = new LmsRecord();
    const second = launch(oneQuiz, bernd, shared);
    expect(second.all('.st-lesson-btn.done')).toHaveLength(0);
    expect(second.all('.quiz-form')).toHaveLength(1);
    second.close();

    expect(bernd.status).toBe('incomplete');
    expect(bernd.statusWrites).toEqual(['incomplete']);
  });

  it('resumes the same learner from the LMS record, in any browser', async () => {
    const dir = await exportPackage([lesson('rules', ack('promise'), quiz('final', { passingScorePct: 50 })), lesson('end', text('t'))]);
    const anna = new LmsRecord();
    const first = launch(dir, anna);
    first.click('.st-ack-btn');
    first.submitQuiz(2);
    first.close();
    expect(anna.status).toBe('incomplete');

    const second = launch(dir, anna);
    expect(second.all('.st-ack-done')).toHaveLength(1);
    expect(second.text()).toContain('Score: 100%');
    second.markComplete();
    second.openLesson(1);
    second.markComplete();
    second.close();

    expect(anna.status).toBe('passed');
    expect(anna.data['cmi.core.score.raw']).toBe('100');
  });

  it('keeps a pass when the course is opened again', () => {
    const anna = new LmsRecord();
    const first = launch(oneQuiz, anna);
    first.submitQuiz(2);
    first.markComplete();
    first.close();
    launch(oneQuiz, anna).close();

    expect(anna.status).toBe('passed');
  });

  it('keeps a pass the LMS recorded when it no longer returns the saved progress', () => {
    const anna = new LmsRecord();
    anna.data['cmi.core.lesson_status'] = 'passed';
    const sco = launch(oneQuiz, anna);
    sco.submitQuiz(0);
    sco.close();

    expect(anna.status).toBe('passed');
  });

  it('lets a learner try a failed quiz again and pass', () => {
    const anna = new LmsRecord();
    const first = launch(oneQuiz, anna);
    first.submitQuiz(0);
    first.markComplete();
    first.close();

    const second = launch(oneQuiz, anna);
    second.click('.st-retry');
    second.submitQuiz(2);
    second.close();

    expect(anna.status).toBe('passed');
    expect(anna.data['cmi.core.score.raw']).toBe('100');
  });

  it('keeps the failed result when the learner closes during a retry', () => {
    const anna = new LmsRecord();
    const sco = launch(oneQuiz, anna);
    sco.submitQuiz(0);
    sco.markComplete();
    sco.click('.st-retry');
    sco.close();

    expect(anna.status).toBe('failed');
    expect(launch(oneQuiz, anna).text()).toContain('Score: 0%');
  });

  it('stops offering another try when the attempts are used up', async () => {
    const dir = await exportPackage([lesson('check', quiz('limited', { passingScorePct: 80, maxAttempts: 2 }))]);
    const anna = new LmsRecord();
    const first = launch(dir, anna);
    first.submitQuiz(0);
    first.click('.st-retry');
    first.submitQuiz(0);
    expect(first.all('.st-retry')).toHaveLength(0);
    first.close();

    expect(launch(dir, anna).all('.st-retry')).toHaveLength(0);
  });

  it('fits a large course into suspend_data and restores all of it', async () => {
    const lessons = Array.from({ length: 150 }, (_, i) => lesson(`l${i}`, ack(`a${i}`), quiz(`q${i}`, { passingScorePct: 50 })));
    const dir = await exportPackage(lessons);
    const anna = new LmsRecord();
    const first = launch(dir, anna);
    lessons.forEach((_, i) => {
      first.openLesson(i);
      first.click('.st-ack-btn');
      first.submitQuiz(2);
      first.markComplete();
    });
    first.close();

    expect(anna.refused).toEqual([]);
    expect(anna.data['cmi.suspend_data'].length).toBeLessThanOrEqual(4096);
    const second = launch(dir, anna);
    expect(second.all('.st-lesson-btn.done')).toHaveLength(150);
    second.close();
    expect(anna.status).toBe('passed');
  });

  it('ignores progress saved for a different version of the course', async () => {
    const before = await exportPackage([lesson('old', text('t')), lesson('other', text('u'))]);
    const anna = new LmsRecord();
    const first = launch(before, anna);
    first.markComplete();
    first.close();

    const after = await exportPackage([lesson('new', quiz('final', { passingScorePct: 50 })), lesson('other', text('u'))]);
    const second = launch(after, anna);
    expect(second.all('.st-lesson-btn.done')).toHaveLength(0);
    second.close();

    expect(anna.status).toBe('incomplete');
  });
});
