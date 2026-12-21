import { HttpException } from '@nestjs/common';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import { ChatAgentService, type ChatEvent } from './chat-agent.service';
import type { OpenSerpClient } from './openserp.client';
import type { LlmService } from '../llm.service';
import type { AiUsageService } from '../ai-usage.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { GuardrailLogService } from './guardrail-log.service';

type Step = { text?: string; calls?: { name: string; args: Record<string, unknown> }[] };

// Plays a fixed script, one step per model call. Stands in for the real model.
class ScriptedModel extends BaseChatModel {
  private index = 0;
  constructor(private readonly steps: Step[]) {
    super({});
  }
  _llmType() {
    return 'scripted';
  }
  bindTools() {
    return this;
  }
  async _generate(_messages: BaseMessage[]): Promise<ChatResult> {
    const step = this.steps[Math.min(this.index++, this.steps.length - 1)];
    const message = new AIMessage({
      content: step.text ?? '',
      tool_calls: (step.calls ?? []).map((c, i) => ({ name: c.name, args: c.args, id: `call_${this.index}_${i}`, type: 'tool_call' as const })),
    });
    return { generations: [{ text: step.text ?? '', message }] };
  }
}

const HIT = { title: 'AI literacy guide', url: 'https://example.org/guide', snippet: 'Art. 4 requires AI literacy.' };

type Setup = { search?: jest.Mock; readPage?: jest.Mock; consume?: jest.Mock; guardrails?: unknown };

function setup(steps: Step[], overrides: Setup = {}) {
  const search = overrides.search ?? jest.fn().mockResolvedValue({ hits: [HIT], dropped: [] });
  const readPage = overrides.readPage ?? jest.fn().mockResolvedValue({ text: 'Page text.' });
  const consume = overrides.consume ?? jest.fn().mockResolvedValue(undefined);
  const record = jest.fn().mockResolvedValue(undefined);
  const llm = { stubbed: false, createChatModel: () => new ScriptedModel(steps) } as unknown as LlmService;
  const client = { enabled: true, search, readPage } as unknown as OpenSerpClient;
  const usage = { consume } as unknown as AiUsageService;
  const prisma = { organization: { findUniqueOrThrow: jest.fn().mockResolvedValue({ aiGuardrails: overrides.guardrails ?? null }) } } as unknown as PrismaService;
  const events = { record } as unknown as GuardrailLogService;
  return { service: new ChatAgentService(llm, client, usage, prisma, events), search, readPage, consume, record };
}

const USER = { orgId: 'org1', userId: 'user1' };
const ask = [{ role: 'user' as const, content: 'What does the AI Act require?' }];
// Runs one turn and gathers what it streamed.
async function run(service: ChatAgentService, useTools = true) {
  const events: ChatEvent[] = [];
  await service.reply(USER, ask, useTools, (event) => events.push(event), new AbortController().signal);
  const done = events.find((e) => e.type === 'done');
  if (done?.type !== 'done') throw new Error('no done event');
  return {
    events,
    reply: done.reply,
    sources: done.sources,
    steps: events.flatMap((e) => (e.type === 'step' ? [e.step] : [])),
    streamed: events.flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join(''),
  };
}

const searchCall = (query: string) => ({ calls: [{ name: 'web_search', args: { query } }] });

describe('ChatAgentService', () => {
  it('searches, answers, keeps real links and removes invented ones', async () => {
    const { service, search, consume, record } = setup([searchCall('AI Act training'), { text: 'See https://example.org/guide and https://evil.test/x for details.' }]);
    const result = await run(service);
    expect(search).toHaveBeenCalledWith('AI Act training', expect.objectContaining({ injection: true }));
    expect(consume).toHaveBeenCalledWith('org1', 'search');
    expect(result.reply).toContain('https://example.org/guide');
    expect(result.reply).not.toContain('evil.test');
    expect(result.reply).toContain('[link removed]');
    expect(record).toHaveBeenCalledWith('org1', 'user1', 'reply', 'unknown_link_removed', '1 link');
    expect(result.sources).toEqual([{ title: HIT.title, url: HIT.url }]);
    expect(result.steps).toEqual([{ tool: 'web_search', status: 'done', input: 'AI Act training', results: [{ title: HIT.title, url: HIT.url }] }]);
  });

  it('does not send personal data to the search service, and logs who tried', async () => {
    const { service, search, record } = setup([searchCall('news about max@firma.de'), { text: 'Done.' }]);
    const result = await run(service);
    expect(search).not.toHaveBeenCalled();
    expect(result.reply).toBe('Done.');
    expect(record).toHaveBeenCalledWith('org1', 'user1', 'web_search', 'email', 'news about [email]');
    expect(result.steps).toEqual([{ tool: 'web_search', status: 'blocked', input: '', results: [] }]);
  });

  it('refuses a word the company blocked', async () => {
    const { service, search, record } = setup([searchCall('Project Falcon news'), { text: 'Ok.' }], { guardrails: { blockedTerms: ['project falcon'] } });
    await run(service);
    expect(search).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith('org1', 'user1', 'web_search', 'blocked_term', '(blocked word)');
  });

  it('applies the company search limit', async () => {
    const { service, search } = setup([searchCall('one two three'), searchCall('four five six'), { text: 'Enough.' }], { guardrails: { maxSearches: 1 } });
    await run(service);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('gives no page reading tool when the company set page reads to zero', async () => {
    const { service, readPage } = setup([searchCall('AI Act'), { calls: [{ name: 'read_web_page', args: { url: HIT.url } }] }, { text: 'Ok.' }], { guardrails: { maxPageReads: 0 } });
    await run(service).catch(() => undefined);
    expect(readPage).not.toHaveBeenCalled();
  });

  it('writes what the search client dropped to the log', async () => {
    const search = jest.fn().mockResolvedValue({ hits: [HIT], dropped: [{ rule: 'injection_in_result', detail: 'bad.test' }] });
    const { service, record } = setup([searchCall('AI Act'), { text: 'Ok.' }], { search });
    await run(service);
    expect(record).toHaveBeenCalledWith('org1', 'user1', 'web_search', 'injection_in_result', 'bad.test');
  });

  it('logs a quota stop as usage_limit', async () => {
    const { service, record } = setup([searchCall('AI Act'), { text: 'Ok.' }], { consume: jest.fn().mockRejectedValue(new HttpException('limit', 429)) });
    await run(service);
    expect(record).toHaveBeenCalledWith('org1', 'user1', 'web_search', 'usage_limit', '');
  });

  it('refuses to read a page that no search returned', async () => {
    const { service, readPage, record } = setup([{ calls: [{ name: 'read_web_page', args: { url: 'https://example.org/secret' } }] }, { text: 'Ok.' }]);
    await run(service);
    expect(readPage).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith('org1', 'user1', 'read_web_page', 'page_not_from_search', 'example.org');
  });

  it('reads a page that a search returned', async () => {
    const { service, readPage } = setup([searchCall('AI Act'), { calls: [{ name: 'read_web_page', args: { url: HIT.url } }] }, { text: 'Read it.' }]);
    await run(service);
    expect(readPage).toHaveBeenCalledWith(HIT.url, expect.objectContaining({ injection: true }));
  });

  it('stops a runaway agent at the search limit', async () => {
    const { service, search } = setup([searchCall('one two three'), searchCall('four five six'), searchCall('seven eight nine'), searchCall('ten eleven twelve'), searchCall('more words here'), { text: 'Enough.' }]);
    await run(service);
    expect(search).toHaveBeenCalledTimes(3);
  });

  it('keeps chatting when the search service is down', async () => {
    const { service } = setup([searchCall('AI Act'), { text: 'Search is down, so I answer from what I know.' }], { search: jest.fn().mockRejectedValue(new Error('down')) });
    const result = await run(service);
    expect(result.reply).toContain('Search is down');
    expect(result.sources).toEqual([]);
  });

  it('streams the answer as it is written, and the tool step comes before it', async () => {
    const { service } = setup([searchCall('AI Act training'), { text: 'Article 4 asks for AI literacy.' }]);
    const result = await run(service);
    expect(result.streamed).toBe('Article 4 asks for AI literacy.');
    const kinds = result.events.map((e) => e.type);
    expect(kinds.indexOf('step')).toBeLessThan(kinds.indexOf('delta'));
    expect(kinds.at(-1)).toBe('done');
  });

  it('answers straight from the model when no tool is on, with no steps', async () => {
    const { service, search } = setup([{ text: 'Who are the learners?' }]);
    const result = await run(service, false);
    expect(result.reply).toBe('Who are the learners?');
    expect(result.streamed).toBe('Who are the learners?');
    expect(result.steps).toEqual([]);
    expect(search).not.toHaveBeenCalled();
  });
});
