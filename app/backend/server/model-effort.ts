import { z } from 'zod';
import { modelProviders, type ModelCatalog, type ModelProvider } from '../../contracts/creation-chat.ts';
import type { ModelConfig } from './creation-model.ts';
import rules from './model-capabilities.json' with { type: 'json' };

const target = z.enum(['low', 'medium', 'high']);
export type TargetEffort = z.infer<typeof target>;
const ruleSet = z.object({
  version: z.literal(1),
  rules: z.array(z.object({
    provider: z.enum(['openai', 'deepseek']), models: z.array(z.string()), levels: z.array(target),
    source: z.url(), reviewed: z.iso.date(),
  })),
}).parse(rules);

export const effortSnapshot = z.object({
  version: z.literal(1), mode: z.enum(['auto', 'default']),
  protocol: z.enum(['responses', 'chat', 'claude', 'gemini']),
  source: z.enum(['service', 'catalog', 'packaged', 'rejected']),
  main: target.optional(), low: target.optional(), medium: target.optional(), high: target.optional(),
  rejected: z.literal(true).optional(), useDefault: z.literal(true).optional(),
});
export type EffortPlan = z.infer<typeof effortSnapshot>;

function protocol(provider: ModelProvider): EffortPlan['protocol'] {
  return provider === 'openai' ? 'responses' : provider === 'anthropic' ? 'claude' : provider === 'google' ? 'gemini' : 'chat';
}

export function planEffort(config: ModelConfig, catalog?: ModelCatalog, main?: TargetEffort, blocked = false): EffortPlan {
  const provider = config.provider ?? 'custom';
  const id = provider === 'google' ? config.model.replace(/^models\//, '') : config.model;
  const plan: EffortPlan = { version: ruleSet.version, protocol: protocol(provider), mode: config.effortMode ?? 'auto',
    source: blocked ? 'rejected' : 'service', main };
  if (blocked || plan.mode === 'default' || config.baseUrl !== modelProviders[provider].baseUrl) return plan;
  const rule = ruleSet.rules.find(item => item.provider === provider && item.models.includes(id));
  const live = !catalog?.stale ? catalog?.models.find(item => item.id === id)?.levels : undefined;
  const levels = provider === 'deepseek' && live ? live : rule?.levels;
  if (!levels?.length) return plan;
  plan.source = live ? 'catalog' : 'packaged';
  for (const goal of target.options) {
    // Never round up. A medium target may fall back to low, never to high.
    if (levels.includes(goal)) plan[goal] = goal;
    else if (goal === 'medium' && levels.includes('low')) plan.medium = 'low';
  }
  return plan;
}

export function selectedEffort(plan?: EffortPlan, stage: 'read' | 'main' = 'main') {
  const goal = stage === 'read' ? 'low' : plan?.main;
  if (!plan || !goal || plan.useDefault || plan.rejected || plan.mode !== 'auto') return;
  return plan[goal];
}
