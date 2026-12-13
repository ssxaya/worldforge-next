import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CreationModel, type ModelConfig } from '../backend/server/creation-model.ts';
import { planEffort, selectedEffort } from '../backend/server/model-effort.ts';
import { modelProviders } from '../contracts/creation-chat.ts';

const config = { provider: 'deepseek' as const, baseUrl: modelProviders.deepseek.baseUrl, model: 'deepseek-flash', apiKey: 'fixture' };

async function capture(connection: ModelConfig, legacy = false) {
  const bodies: Record<string, unknown>[] = [];
  const model = new CreationModel(undefined, connection, async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response('', { status: 503 });
  });
  const frozen = legacy ? undefined : model.plan('high');
  for (const stage of ['read', 'main'] as const) {
    await assert.rejects(model.adapter(model.identify().identity, frozen, stage).getResponse({
      modelSettings: {}, input: 'test', tools: [], handoffs: [], outputType: 'text', tracing: false,
    }), { code: 'MODEL_HTTP' });
  }
  assert.equal(bodies.length, 2);
  return bodies;
}

test('wire format follows protocol and stage, never infers from a lookalike gateway or a legacy task', async () => {
  assert.deepEqual((await capture(config)).map(b => b.reasoning_effort), ['low', 'high']);
  const openai = { ...config, provider: 'openai' as const, baseUrl: modelProviders.openai.baseUrl, model: 'gpt-5' };
  assert.deepEqual((await capture(openai)).map(b => b.reasoning), [{ effort: 'low' }, { effort: 'high' }]);
  for (const bodies of [await capture(config, true), await capture({ ...config, provider: 'custom' }),
    await capture({ ...config, effortMode: 'default' }), await capture({ ...openai, model: 'unknown' })]) {
    assert.ok(bodies.every(b => !b.reasoning_effort && !b.reasoning));
  }
});

test('metadata overrides packaged values, does not round up, and unknown stages stay at default', () => {
  const catalog = { models: [{ id: config.model, generation: 'unknown' as const, levels: ['high'] }], fetchedAt: 1, stale: false };
  assert.equal(selectedEffort(planEffort(config, catalog, 'medium')), undefined);
  assert.equal(selectedEffort(planEffort(config, catalog, 'high'), 'read'), undefined);
  assert.equal(selectedEffort(planEffort(config, { ...catalog, stale: true }, 'medium')), 'low');
  assert.equal(selectedEffort(planEffort(config)), undefined);
  catalog.models[0]!.levels = [];
  assert.equal(selectedEffort(planEffort(config, catalog, 'high')), undefined);
});
