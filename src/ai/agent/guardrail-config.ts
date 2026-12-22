import { z } from 'zod';

// What an admin can change about the chat agent's guardrails (Data & privacy). The fixed protections
// are not here on purpose: address safety (https, no internal hosts, only pages a search returned),
// size and time limits, the provider circuit breaker and the monthly quota are always on.
export const GuardrailConfigSchema = z.object({
  personalData: z.boolean().default(true), // refuse search words with emails, numbers, secrets, web addresses
  injection: z.boolean().default(true), // drop results and pages that try to steer the model
  unknownLinks: z.boolean().default(true), // remove links in a reply that no tool returned
  maxSearches: z.number().int().min(1).max(5).default(3),
  maxPageReads: z.number().int().min(0).max(3).default(2),
  blockedTerms: z.array(z.string().trim().min(2).max(60)).max(50).default([]), // never searched for
  blockedDomains: z.array(z.string().trim().toLowerCase().min(3).max(100)).max(100).default([]), // never shown or read
});

export type GuardrailConfig = z.infer<typeof GuardrailConfigSchema>;

export function normalizeDomain(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/?#:].*$/, '');
}

// Reads the stored value, falling back to the safe defaults for anything missing or broken.
export function resolveGuardrails(stored: unknown): GuardrailConfig {
  const parsed = GuardrailConfigSchema.safeParse(stored ?? {});
  const config = parsed.success ? parsed.data : GuardrailConfigSchema.parse({});
  return { ...config, blockedDomains: [...new Set(config.blockedDomains.map(normalizeDomain).filter(Boolean))] };
}
