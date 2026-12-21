import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import { ChatAgentService } from './chat-agent.service';
import type { OpenSerpClient } from './openserp.client';
import type { LlmService } from '../llm.service';
import type { AiUsageService } from '../ai-usage.service';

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

function setup(steps: Step[], overrides: { search?: jest.Mock; readPage?: jest.Mock; consume?: jest.Mock } = {}) {
  const search = overrides.search ?? jest.fn().mockResolvedValue([HIT]);
  const readPage = overrides.readPage ?? jest.fn().mockResolvedValue('Page text.');
  const consume = overrides.consume ?? jest.fn().mockResolvedValue(undefined);
  const llm = { stubbed: false, createChatModel: () => new ScriptedModel(steps) } as unknown as LlmService;
  const client = { enabled: true, search, readPage } as unknown as OpenSerpClient;
  const usage = { consume } as unknown as AiUsageService;
  return { service: new ChatAgentService(llm, client, usage), search, readPage, consume };
}

const ask = [{ role: 'user' as const, content: 'What does the AI Act require?' }];
const searchCall = (query: string) => ({ calls: [{ name: 'web_search', args: { query } }] });

describe('ChatAgentService', () => {
  it('searches, answers, keeps real links and removes invented ones', async () => {
    const { service, search, consume } = setup([searchCall('AI Act training'), { text: 'See https://example.org/guide and https://evil.test/x for details.' }]);
    const result = await service.reply('org1', ask);
    expect(search).toHaveBeenCalledWith('AI Act training');
    expect(consume).toHaveBeenCalledWith('org1', 'search');
    expect(result.reply).toContain('https://example.org/guide');
    expect(result.reply).not.toContain('evil.test');
    expect(result.reply).toContain('[link removed]');
    expect(result.sources).toEqual([{ title: HIT.title, url: HIT.url }]);
  });

  it('does not send personal data to the search service', async () => {
    const { service, search } = setup([searchCall('news about max@firma.de'), { text: 'Done.' }]);
    const result = await service.reply('org1', ask);
    expect(search).not.toHaveBeenCalled();
    expect(result.reply).toBe('Done.');
  });

  it('refuses to read a page that no search returned', async () => {
    const { service, readPage } = setup([{ calls: [{ name: 'read_web_page', args: { url: 'https://example.org/secret' } }] }, { text: 'Ok.' }]);
    await service.reply('org1', ask);
    expect(readPage).not.toHaveBeenCalled();
  });

  it('reads a page that a search returned', async () => {
    const { service, readPage } = setup([searchCall('AI Act'), { calls: [{ name: 'read_web_page', args: { url: HIT.url } }] }, { text: 'Read it.' }]);
    await service.reply('org1', ask);
    expect(readPage).toHaveBeenCalledWith(HIT.url);
  });

  it('stops a runaway agent at the search limit', async () => {
    const { service, search } = setup([searchCall('one two three'), searchCall('four five six'), searchCall('seven eight nine'), searchCall('ten eleven twelve'), searchCall('more words here'), { text: 'Enough.' }]);
    await service.reply('org1', ask);
    expect(search).toHaveBeenCalledTimes(3);
  });

  it('keeps chatting when the search service is down', async () => {
    const { service } = setup([searchCall('AI Act'), { text: 'Search is down, so I answer from what I know.' }], { search: jest.fn().mockRejectedValue(new Error('down')) });
    const result = await service.reply('org1', ask);
    expect(result.reply).toContain('Search is down');
    expect(result.sources).toEqual([]);
  });
});
