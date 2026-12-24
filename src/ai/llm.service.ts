import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { apiError } from '../common/api-error';
import { ChatOpenAI } from '@langchain/openai';
import { GenerateOutlineSectionDto } from './dto/generate-outline.dto';
import { sanitizeLessonHtml } from './sanitize-html';
import { LESSON_INSTRUCTIONS, LESSON_SCHEMA, draftLesson, lessonBlocks, lessonText, type BlockDraft, type StructuredLesson } from './lesson-blocks';

export type GeneratedLesson = { title: string; blocks: BlockDraft[]; estimatedMinutes: number };
export type GeneratedModule = { title: string; lessons: GeneratedLesson[] };
export type GeneratedOutline = { modules: GeneratedModule[] };
export type ChatMessage = { role: 'user' | 'assistant'; content: string };

// What the studio's draft job tells the model about the course. It holds the
// author's brief and attachments only, never anything about learners.
export type DraftContext = {
  brief: string;
  audience: string;
  language: 'de' | 'en';
  tone: 'friendly' | 'formal' | 'neutral';
  sourceText: string;
  // The uploaded documents behind sourceText, so a quote can be checked against the one it came from.
  sourceDocs?: SourceDoc[];
};
export type DraftOutline = { title: string; modules: { title: string; lessons: string[] }[] };
export type WrittenLesson = { bodyHtml: string; estimatedMinutes: number };
// A drafted lesson: its blocks in order, the reading time, and the text for writing the quiz from.
export type DraftedLesson = { blocks: BlockDraft[]; estimatedMinutes: number; text: string };
export type SuggestAction = 'shorten' | 'add_example' | 'simplify' | 'translate_de';

import type { SourceDoc } from './citations';
import { CRITIC_INSTRUCTIONS, CRITIC_SCHEMA, toCriticNotes, type CriticNote } from './critic';
import { QUESTION_INSTRUCTIONS, QUESTION_SCHEMA, stubQuestions, toQuestionOrNull, type DraftQuestion } from './questions';
import { rewriteSpec } from './block-rewrite';

const SOURCE_CHARS = 15000;
const LANGUAGE_NAME = { de: 'German', en: 'English' } as const;
const SUGGEST_INSTRUCTION: Record<SuggestAction, string> = {
  shorten: 'Make the lesson about half as long. Keep every important fact.',
  add_example: 'Add one short, concrete workplace example. Keep the rest unchanged.',
  simplify: 'Rewrite in simpler words and shorter sentences (reading level B1). Keep the facts.',
  translate_de: 'Translate the lesson to German. Keep the structure.',
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const AUTHORING_SYSTEM_PROMPT =
  'You are an AI course-authoring interviewer for a corporate training platform. A subject-matter ' +
  "expert is describing a course they want built — ask short, focused questions about the learners' " +
  'audience, the goals, and the key topics/documents they want covered, one or two at a time, not a ' +
  'long list at once. Once you have enough to draft a solid outline (usually after 3-5 exchanges), ' +
  'say so plainly and tell them they can click "Generate course" — do not keep asking indefinitely. ' +
  'Write plain text only. The chat does not show Markdown, so no asterisks, no headings and no [text](link) links. ' +
  'Write a web address in full on its own.';

const OUTLINE_SCHEMA = {
  type: 'object',
  properties: {
    modules: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          lessons: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              properties: { title: { type: 'string' }, ...LESSON_SCHEMA.properties },
              required: ['title', ...LESSON_SCHEMA.required],
              additionalProperties: false,
            },
          },
        },
        required: ['title', 'lessons'],
        additionalProperties: false,
      },
    },
  },
  required: ['modules'],
  additionalProperties: false,
};

// Isolated behind this service (not called directly from the processor) so
// the "call the model, parse the result, validate its shape" concerns stay
// in one place — same reasoning as StorageService wrapping the MinIO client.
//
// The provider is replaceable by configuration alone (NFA6.3): the service
// speaks the OpenAI chat-completions protocol, which self-hosted and
// German-hosted model services offer too, and takes its endpoint, key and
// model from AI_BASE_URL / AI_API_KEY / AI_MODEL. OpenAI itself is only the
// development provider (OPENAI_API_KEY / OPENAI_MODEL are the old names,
// still read when the AI_* ones are unset).
@Injectable()
export class LlmService {
  // Built lazily, not in the constructor: the client throws eagerly if no
  // apiKey is configured, and constructor-time construction would crash the
  // whole app at boot for anyone who hasn't set a key yet — this way only an
  // actual generation attempt fails.
  private client: OpenAI | null = null;

  constructor(private readonly config: ConfigService) {}

  // The provider's endpoint, key and model: the same for the plain client and for the chat agent.
  private providerConfig() {
    const apiKey = this.config.get<string>('AI_API_KEY') || this.config.get<string>('OPENAI_API_KEY');
    if (!apiKey) throw new Error('AI_API_KEY is not configured');
    const baseURL = this.config.get<string>('AI_BASE_URL') || undefined;
    // Without a base URL the client calls api.openai.com (US). That is
    // fine for development only: production, and any deployment that tells
    // customers its AI is EU-hosted, must name its endpoint (R2).
    const euOnly = this.config.get<string>('NODE_ENV') === 'production' || this.config.get<string>('AI_PROVIDER_MODE') === 'eu_hosted';
    if (!baseURL && euOnly) throw new Error('AI_BASE_URL is not configured (an EU-hosted AI endpoint is required)');
    const model = this.config.get<string>('AI_MODEL') || this.config.get<string>('OPENAI_MODEL', 'gpt-4o-mini');
    return { apiKey, baseURL, model };
  }

  private getClient(): OpenAI {
    if (!this.client) {
      const { apiKey, baseURL } = this.providerConfig();
      this.client = new OpenAI({ apiKey, baseURL });
    }
    return this.client;
  }

  // The same provider, as a LangChain model for the chat agent.
  createChatModel(): ChatOpenAI {
    const { apiKey, baseURL, model } = this.providerConfig();
    return new ChatOpenAI({ apiKey, model, configuration: { baseURL } });
  }

  // With AI_STUB=1 (never in production) every call returns canned content,
  // so the AI flows can be run without a provider key.
  get stubbed() {
    return this.config.get<string>('AI_STUB') === '1' && this.config.get<string>('NODE_ENV') !== 'production';
  }

  // Rejects up front when the server has no usable provider, so that nothing is charged for a call that cannot be made.
  assertConfigured() {
    if (this.stubbed) return;
    try {
      this.providerConfig();
    } catch {
      throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'ai_not_configured', 'AI features are not set up on this server.');
    }
  }

  // The one place that calls the provider. `json` asks for a reply that
  // follows the schema; the callers still check the shape themselves.
  private async request(
    messages: { role: 'system' | 'user' | 'assistant'; content: string }[],
    json?: { name: string; schema: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<string> {
    const response = await this.getClient().chat.completions.create(
      {
        model: this.providerConfig().model,
        messages,
        ...(json && { response_format: { type: 'json_schema' as const, json_schema: { name: json.name, strict: true, schema: json.schema } } }),
      },
      { signal },
    );
    const content = response.choices[0]?.message?.content;
    if (!content) throw new Error(`The AI returned no content${json ? ` for ${json.name}` : ''}`);
    return content;
  }

  async generateOutline(
    title: string,
    description?: string,
    sections?: GenerateOutlineSectionDto[],
  ): Promise<GeneratedOutline> {
    const hasSections = sections && sections.length > 0;
    const userContent = [
      `Title: ${title}`,
      description ? `Overview: ${description}` : null,
      hasSections ? renderSectionsPrompt(sections!) : null,
    ]
      .filter(Boolean)
      .join('\n\n');

    const outline = await this.completeJson<{ modules?: { title: string; lessons?: (StructuredLesson & { title: string })[] }[] }>(
      'course_outline',
      OUTLINE_SCHEMA,
      'You design corporate training course outlines. Given a course title and an ' +
        'optional overview, produce 3-6 modules, each with 2-5 short lessons. ' +
        `Write every lesson in full, for adults who read it in a few minutes. ${LESSON_INSTRUCTIONS} If the ` +
        'user message lists specific modules (and lessons) to use, follow that structure ' +
        'closely: same number and order of modules, same titles where one is given (choose ' +
        'a fitting title only where none was given), and one generated lesson per listed ' +
        "lesson brief — still write each lesson's full body yourself from its brief, don't " +
        'just restate the brief.',
      userContent,
      undefined,
      () => ({ modules: [{ title: 'Module 1', lessons: [{ title: 'Lesson 1.1', goal: `Explain ${title}.`, scenario: '', chunks: [{ heading: 'Overview', bodyHtml: `<p>About ${title}.</p>` }], example: { title: '', text: '' }, selfCheck: { prompt: '', answer: '' }, takeaways: [], terms: [], estimatedMinutes: 3 }] }] }),
    );
    if (!Array.isArray(outline.modules) || outline.modules.length === 0) {
      throw new Error('The AI returned an outline with no modules');
    }
    for (const module of outline.modules) {
      if (!Array.isArray(module.lessons) || module.lessons.length === 0) {
        throw new Error(`The AI returned a module ("${module.title}") with no lessons`);
      }
    }

    return {
      modules: outline.modules.map((module) => ({
        title: module.title,
        lessons: module.lessons!.map((lesson) => ({
          title: lesson.title,
          blocks: lessonBlocks(lesson),
          estimatedMinutes: Math.min(Math.max(Math.round(lesson.estimatedMinutes) || 4, 1), 30),
        })),
      })),
    };
  }

  // ── Course Studio drafting ──────────────────────────────────────────────
  private async completeJson<T>(name: string, schema: Record<string, unknown>, system: string, user: string, signal: AbortSignal | undefined, stub: () => T): Promise<T> {
    if (this.stubbed) {
      await sleep(Number(this.config.get<string>('AI_STUB_DELAY_MS', '400')));
      signal?.throwIfAborted();
      return stub();
    }
    const content = await this.request(
      [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      { name, schema },
      signal,
    );
    try {
      return JSON.parse(content) as T;
    } catch {
      throw new Error(`The AI returned malformed JSON for ${name}`);
    }
  }

  private briefPrompt(ctx: DraftContext) {
    return [
      `Course brief: ${ctx.brief}`,
      `Audience: ${ctx.audience}`,
      `Language: ${LANGUAGE_NAME[ctx.language]}. Tone: ${ctx.tone}.`,
      ctx.sourceText ? `Source material (use it, do not invent facts beyond it):\n${ctx.sourceText.slice(0, SOURCE_CHARS)}` : null,
    ]
      .filter(Boolean)
      .join('\n');
  }

  async draftOutline(ctx: DraftContext, moduleCount: number, signal?: AbortSignal): Promise<DraftOutline> {
    const schema = {
      type: 'object',
      properties: {
        title: { type: 'string' },
        modules: {
          type: 'array',
          items: {
            type: 'object',
            properties: { title: { type: 'string' }, lessons: { type: 'array', items: { type: 'string' } } },
            required: ['title', 'lessons'],
            additionalProperties: false,
          },
        },
      },
      required: ['title', 'modules'],
      additionalProperties: false,
    };
    const outline = await this.completeJson<DraftOutline>(
      'draft_outline',
      schema,
      `You design corporate training courses. Return a short course title and exactly ${moduleCount} modules, each with 2 to 5 lesson titles. Titles only, no lesson text. Write in ${LANGUAGE_NAME[ctx.language]}.`,
      this.briefPrompt(ctx),
      signal,
      () => ({
        title: ctx.brief.slice(0, 60),
        modules: Array.from({ length: moduleCount }, (_, m) => ({ title: `Module ${m + 1}`, lessons: [1, 2, 3].map((l) => (ctx.brief.includes('[fail]') && m === 0 && l === 2 ? 'Lesson FAIL' : `Lesson ${m + 1}.${l}`)) })),
      }),
    );
    if (!outline.title?.trim() || !Array.isArray(outline.modules) || outline.modules.length === 0 || outline.modules.some((m) => !m.title?.trim() || !Array.isArray(m.lessons) || m.lessons.length === 0)) {
      throw new Error('The AI returned an unusable outline');
    }
    return outline;
  }

  async writeLesson(ctx: DraftContext, course: string, module: string, lesson: string, allTitles: string[], signal?: AbortSignal, request?: string): Promise<DraftedLesson> {
    const { lesson: written, blocks } = await draftLesson(lesson, (fixes) => this.completeJson<StructuredLesson>(
      'lesson',
      LESSON_SCHEMA,
      `You write one lesson of a corporate training course for adults who read it in a few minutes. ${LESSON_INSTRUCTIONS} Write in ${LANGUAGE_NAME[ctx.language]}.`,
      `${this.briefPrompt(ctx)}\n\nCourse: ${course}\nModule: ${module}\nWrite the lesson: ${lesson}\nOther lessons of the course (do not repeat them): ${allTitles.join('; ')}${request ? `\nThe author asks for this change. Follow it: ${request}` : ''}${fixes.length > 0 ? `\n\nYour first draft broke these rules. Write the whole lesson again and fix every one:\n- ${fixes.join('\n- ')}` : ''}`,
      signal,
      () => {
        if (lesson.includes('FAIL')) throw new Error('stub lesson failure');
        return {
          goal: `Explain ${lesson}.`,
          scenario: `A team meets ${lesson} at work.`,
          chunks: [1, 2, 3].map((n) => ({ heading: `${lesson} part ${n}`, bodyHtml: `<p>About <strong>${lesson}</strong>.</p><script>alert(1)</script>` })),
          example: { title: 'Example', text: `An example of ${lesson}.` },
          selfCheck: { prompt: `What is ${lesson}?`, answer: `It is ${lesson}.` },
          takeaways: ['One', 'Two', 'Three'],
          terms: [],
          statement: `Remember the main idea of ${lesson}.`,
          steps: [],
          practiceStory: `Sam has to decide what to do about ${lesson}.`,
          practice: stubQuestions(2),
          images: [{ position: 0, ratio: '16:9', brief: `A scene about ${lesson}.`, caption: lesson }],
          explore: { kind: 'accordion', items: [1, 2, 3].map((n) => ({ title: `Item ${n}`, body: `About ${lesson} ${n}.`, date: '' })) },
          estimatedMinutes: 4,
        };
      },
    ), ctx.sourceDocs);
    return { blocks, text: lessonText(blocks), estimatedMinutes: Math.min(Math.max(Math.round(written.estimatedMinutes) || 4, 1), 30) };
  }

  // The final quiz. `lessonTexts` are labelled "Lesson N: title", and each question says which N it tests, so the course
  // can show which lesson nothing tests. Questions come back with `lessonNumber`, which the caller turns into a lesson id.
  async writeQuiz(ctx: DraftContext, course: string, lessonTexts: string[], questionCount: number, signal?: AbortSignal): Promise<(Record<string, unknown> & { lessonNumber?: number })[]> {
    const schema = {
      type: 'object',
      properties: { questions: { type: 'array', items: { ...QUESTION_SCHEMA, properties: { ...QUESTION_SCHEMA.properties, lesson: { type: 'integer' } }, required: [...QUESTION_SCHEMA.required, 'lesson'] } } },
      required: ['questions'],
      additionalProperties: false,
    };
    const { questions } = await this.completeJson<{ questions: (DraftQuestion & { lesson?: number })[] }>(
      'quiz',
      schema,
      `You write the final quiz of a corporate training course: exactly ${questionCount} questions. ${QUESTION_INSTRUCTIONS} Base them only on the lessons. Spread the questions over the lessons, so that every lesson is tested at least once when there are enough questions. lesson is the number N of the lesson the question tests. Write in ${LANGUAGE_NAME[ctx.language]}.`,
      `Course: ${course}\nLessons:\n${lessonTexts.join('\n---\n').slice(0, SOURCE_CHARS)}`,
      signal,
      () => ({ questions: stubQuestions(questionCount).map((q, i) => ({ ...q, lesson: (i % Math.max(lessonTexts.length, 1)) + 1 })) }),
    );
    const valid = (Array.isArray(questions) ? questions : []).flatMap((raw, i) => {
      const q = toQuestionOrNull(raw, i + 1);
      return q ? [{ ...q, ...(Number.isInteger(raw.lesson) && raw.lesson! >= 1 ? { lessonNumber: raw.lesson } : {}) }] : [];
    }).slice(0, questionCount).map((q, i) => ({ ...q, id: `q_${i + 1}` }));
    if (valid.length === 0) throw new Error('The AI returned no usable quiz questions');
    return valid;
  }

  // The critic pass. `lessonTexts` are labelled "Lesson N: title". Returns notes about weak spots, never new content.
  async reviewLessons(ctx: DraftContext, course: string, lessonTexts: string[], lessonCount: number, signal?: AbortSignal): Promise<CriticNote[]> {
    const { notes } = await this.completeJson<{ notes: unknown }>(
      'course_review',
      CRITIC_SCHEMA,
      `${CRITIC_INSTRUCTIONS} Write in ${LANGUAGE_NAME[ctx.language]}.`,
      `${this.briefPrompt(ctx)}\n\nCourse: ${course}\nLessons:\n${lessonTexts.join('\n---\n').slice(0, SOURCE_CHARS)}`,
      signal,
      () => ({ notes: [] }),
    );
    return toCriticNotes(notes, lessonCount);
  }

  // Writes one block again from the rest of its lesson. Returns the new content, or null when this kind of block cannot be written by the AI.
  async rewriteBlock(ctx: DraftContext, info: { course: string; lesson: string; lessonText: string; type: string; current: Record<string, unknown>; request?: string }, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
    const spec = rewriteSpec(info.type, info.current);
    if (!spec) return null;
    const raw = await this.completeJson<Record<string, unknown>>(
      spec.name,
      spec.schema,
      `You rewrite one block of a lesson in a corporate training course. Write this: ${spec.task} Plain text only, no Markdown. Do not repeat the other parts of the lesson. Write in ${LANGUAGE_NAME[ctx.language]}.`,
      `${this.briefPrompt(ctx)}\n\nCourse: ${info.course}\nLesson: ${info.lesson}\nThe rest of the lesson:\n${info.lessonText.slice(0, SOURCE_CHARS)}${info.request ? `\nThe author asks for this change. Follow it: ${info.request}` : ''}`,
      signal,
      () => this.stubBlock(spec.name),
    );
    const content = spec.build(raw, info.current);
    if (!content) throw new Error('The AI returned an unusable block');
    return content;
  }

  private stubBlock(name: string): Record<string, unknown> {
    const entry = { title: 'Item', body: 'Text.', date: '1', front: 'Term', back: 'Meaning' };
    switch (name) {
      case 'quiz':
        return { questions: stubQuestions(4) };
      case 'accordion':
      case 'timeline':
        return { items: [entry, entry], events: [entry, entry] };
      case 'flashcards':
        return { cards: [entry, entry] };
      default:
        return { ...entry, text: 'Text.', heading: 'Heading', bodyHtml: '<p>Text.</p>', prompt: 'Question?', answer: 'Answer.' };
    }
  }

  async suggestLesson(action: SuggestAction, bodyHtml: string, signal?: AbortSignal): Promise<WrittenLesson> {
    const schema = {
      type: 'object',
      properties: { bodyHtml: { type: 'string' }, estimatedMinutes: { type: 'integer' } },
      required: ['bodyHtml', 'estimatedMinutes'],
      additionalProperties: false,
    };
    const suggestion = await this.completeJson<WrittenLesson>(
      'lesson_suggestion',
      schema,
      `You edit one lesson of a corporate training course. ${SUGGEST_INSTRUCTION[action]} Use only these HTML tags: p, h3, ul, li, strong, em, blockquote. estimatedMinutes is the new reading time.`,
      bodyHtml,
      signal,
      () => ({ bodyHtml: `<p>(${action}) ${bodyHtml.replace(/<[^>]+>/g, ' ').slice(0, 80)}</p>`, estimatedMinutes: 3 }),
    );
    const cleaned = sanitizeLessonHtml(suggestion.bodyHtml ?? '');
    if (!cleaned) throw new Error('The AI returned an empty suggestion');
    return { bodyHtml: cleaned, estimatedMinutes: Math.min(Math.max(Math.round(suggestion.estimatedMinutes) || 3, 1), 30) };
  }
}

// Turns the AI Generator page's module/lesson brief drafts into a numbered
// outline the model can follow structurally — plain text, not JSON, since
// this goes into a chat `content` string alongside the free-text overview,
// not the (separately schema-constrained) response.
function renderSectionsPrompt(sections: GenerateOutlineSectionDto[]): string {
  const moduleLines = sections.map((section, i) => {
    const heading = `${i + 1}. ${section.title?.trim() || '(untitled — choose a fitting title)'}`;
    const brief = section.brief?.trim() ? `\n   Brief: ${section.brief.trim()}` : '';
    const lessons = section.lessons ?? [];
    const lessonLines = lessons.length
      ? '\n' +
        lessons
          .map((lesson, j) => {
            const lessonHeading = `   ${i + 1}.${j + 1} ${lesson.title?.trim() || '(untitled — choose a fitting title)'}`;
            const lessonBrief = lesson.brief?.trim() ? ` — ${lesson.brief.trim()}` : '';
            return `${lessonHeading}${lessonBrief}`;
          })
          .join('\n')
      : '';
    return `${heading}${brief}${lessonLines}`;
  });

  return (
    'Use exactly this module structure (module number, optional title, optional brief, then its ' +
    'listed lessons):\n' +
    moduleLines.join('\n')
  );
}
