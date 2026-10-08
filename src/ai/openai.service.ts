import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { GenerateOutlineSectionDto } from './dto/generate-outline.dto';

export type GeneratedLesson = { title: string; body: string };
export type GeneratedModule = { title: string; lessons: GeneratedLesson[] };
export type GeneratedOutline = { modules: GeneratedModule[] };
export type ChatMessage = { role: 'user' | 'assistant'; content: string };

const AUTHORING_SYSTEM_PROMPT =
  'You are an AI course-authoring interviewer for a corporate training platform. A subject-matter ' +
  "expert is describing a course they want built — ask short, focused questions about the learners' " +
  'audience, the goals, and the key topics/documents they want covered, one or two at a time, not a ' +
  'long list at once. Once you have enough to draft a solid outline (usually after 3-5 exchanges), ' +
  'say so plainly and tell them they can click "Generate course" — do not keep asking indefinitely.';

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
              properties: {
                title: { type: 'string' },
                body: { type: 'string' },
              },
              required: ['title', 'body'],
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
@Injectable()
export class OpenAiService {
  // Built lazily, not in the constructor: the OpenAI client throws eagerly
  // if no apiKey is configured, and constructor-time construction would
  // crash the whole app at boot for anyone who hasn't set OPENAI_API_KEY
  // yet — this way only an actual generation attempt fails.
  private client: OpenAI | null = null;

  constructor(private readonly config: ConfigService) {}

  private getClient(): OpenAI {
    if (!this.client) {
      const apiKey = this.config.get<string>('OPENAI_API_KEY');
      if (!apiKey) throw new Error('OPENAI_API_KEY is not configured');
      this.client = new OpenAI({ apiKey });
    }
    return this.client;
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

    const response = await this.getClient().chat.completions.create({
      model: this.config.get<string>('OPENAI_MODEL', 'gpt-4o-mini'),
      messages: [
        {
          role: 'system',
          content:
            'You design corporate training course outlines. Given a course title and an ' +
            'optional overview, produce 3-6 modules, each with 2-5 short lessons. ' +
            "Each lesson's body should be 2-4 paragraphs of clear, practical training " +
            'content a learner can read directly — not a placeholder or summary. If the ' +
            'user message lists specific modules (and lessons) to use, follow that structure ' +
            'closely: same number and order of modules, same titles where one is given (choose ' +
            'a fitting title only where none was given), and one generated lesson per listed ' +
            "lesson brief — still write each lesson's full body yourself from its brief, don't " +
            'just restate the brief.',
        },
        {
          role: 'user',
          content: userContent,
        },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'course_outline', strict: true, schema: OUTLINE_SCHEMA },
      },
    });

    const content = response.choices[0]?.message?.content;
    if (!content) throw new Error('OpenAI returned no outline content');

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error('OpenAI returned malformed JSON for the course outline');
    }

    const outline = parsed as Partial<GeneratedOutline>;
    if (!Array.isArray(outline.modules) || outline.modules.length === 0) {
      throw new Error('OpenAI returned an outline with no modules');
    }
    for (const module of outline.modules) {
      if (!Array.isArray(module.lessons) || module.lessons.length === 0) {
        throw new Error(`OpenAI returned a module ("${module.title}") with no lessons`);
      }
    }

    return outline as GeneratedOutline;
  }

  // Plain multi-turn completion, no JSON-schema constraint — this is the
  // conversational AI Authoring interview, not outline generation. The
  // caller (AiController.chat) is stateless: the full transcript comes in
  // every call, so this method never sees or needs prior turns beyond what
  // it's handed.
  async chat(messages: ChatMessage[]): Promise<string> {
    const response = await this.getClient().chat.completions.create({
      model: this.config.get<string>('OPENAI_MODEL', 'gpt-4o-mini'),
      messages: [{ role: 'system', content: AUTHORING_SYSTEM_PROMPT }, ...messages],
    });

    const content = response.choices[0]?.message?.content;
    if (!content) throw new Error('OpenAI returned no chat reply');
    return content;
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
