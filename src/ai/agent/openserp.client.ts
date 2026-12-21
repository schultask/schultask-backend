import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { GuardrailConfig } from './guardrail-config';
import { GuardrailRule, MAX_PAGE_CHARS, MAX_SNIPPET_CHARS, cleanUntrusted, isBlockedDomain, looksLikeInjection, normalizeUrl } from './guardrails';
import { ProviderGuard } from './provider-guard';

const MAX_RESULTS = 5;
const MAX_RESPONSE_BYTES = 1_000_000;
const SEARCH_TIMEOUT_MS = 12_000;
const PAGE_TIMEOUT_MS = 20_000;

const SearchResponse = z.object({
  results: z
    .array(z.object({ title: z.string(), url: z.string(), snippet: z.string().optional(), domain: z.string().optional(), type: z.string().optional() }))
    .default([]),
});

export type SearchHit = { title: string; url: string; snippet: string };
// A result or page the client dropped, so the caller can write it to the guardrail log.
export type Dropped = { rule: GuardrailRule; detail: string };
type ClientRules = Pick<GuardrailConfig, 'injection' | 'blockedDomains'>;

// The one place that talks to the self-hosted OpenSERP service (REST). It is only reachable on the
// internal network. The model never sets the engine, the result count or any other parameter.
@Injectable()
export class OpenSerpClient {
  private readonly logger = new Logger(OpenSerpClient.name);
  private readonly guard = new ProviderGuard({ maxConcurrent: 4, failureThreshold: 5, openForMs: 60_000 });

  constructor(private readonly config: ConfigService) {}

  private get baseUrl(): string | null {
    return this.config.get<string>('OPENSERP_URL')?.replace(/\/+$/, '') || null;
  }

  get enabled(): boolean {
    return this.baseUrl !== null;
  }

  private get engine(): string {
    return this.config.get<string>('OPENSERP_ENGINE') || 'duckduckgo';
  }

  // Reads the body with a size limit, so a huge or endless answer cannot fill our memory.
  private async fetchText(path: string, params: Record<string, string>, timeoutMs: number): Promise<string> {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (!response.ok) throw new Error(`Search service answered ${response.status}`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Search service sent no body');
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('Search service answer is too large');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async search(query: string, rules: ClientRules): Promise<{ hits: SearchHit[]; dropped: Dropped[] }> {
    const started = Date.now();
    const text = await this.guard.run(() => this.fetchText(`/${this.engine}/search`, { text: query, limit: String(MAX_RESULTS) }, SEARCH_TIMEOUT_MS));
    const parsed = SearchResponse.parse(JSON.parse(text));
    const hits: SearchHit[] = [];
    const dropped: Dropped[] = [];
    for (const item of parsed.results) {
      const url = normalizeUrl(item.url);
      if (!url || (item.type && item.type !== 'organic')) continue;
      const title = cleanUntrusted(item.title, 200);
      const snippet = cleanUntrusted(item.snippet ?? '', MAX_SNIPPET_CHARS);
      if (isBlockedDomain(url, rules.blockedDomains)) {
        dropped.push({ rule: 'blocked_domain', detail: new URL(url).hostname });
        continue;
      }
      if (rules.injection && looksLikeInjection(`${title}\n${snippet}`)) {
        this.logger.warn(`Dropped a search result that looks like prompt injection (${new URL(url).hostname})`);
        dropped.push({ rule: 'injection_in_result', detail: new URL(url).hostname });
        continue;
      }
      hits.push({ title, url, snippet });
      if (hits.length === MAX_RESULTS) break;
    }
    this.logger.log(`web_search: ${hits.length} results in ${Date.now() - started} ms`);
    return { hits, dropped };
  }

  // Returns null text when the page looks like it tries to steer the model.
  async readPage(url: string, rules: ClientRules): Promise<{ text: string | null; dropped?: Dropped }> {
    const started = Date.now();
    const text = await this.guard.run(() => this.fetchText('/extract', { url, mode: 'fast', format: 'markdown' }, PAGE_TIMEOUT_MS));
    const cleaned = cleanUntrusted(text, MAX_PAGE_CHARS);
    this.logger.log(`read_web_page: ${cleaned.length} characters in ${Date.now() - started} ms (${new URL(url).hostname})`);
    if (rules.injection && looksLikeInjection(cleaned)) {
      this.logger.warn(`Dropped a page that looks like prompt injection (${new URL(url).hostname})`);
      return { text: null, dropped: { rule: 'injection_in_page', detail: new URL(url).hostname } };
    }
    return { text: cleaned };
  }
}
