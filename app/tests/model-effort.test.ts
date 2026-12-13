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

test('manual effort is exact, revision guarded, frozen for retries and scoped to the selected model', async () => {
  const model = new CreationModel(undefined, config);
  const settings = { provider: config.provider, model: config.model, expectedRevision: 0 };
  assert.deepEqual(model.read().effortLevels, ['low', 'high']);
  assert.throws(() => model.update({ ...settings, effortMode: 'medium' }), { code: 'MODEL_CONFIG' });
  assert.equal(model.update({ ...settings, effortMode: 'high' }).effortMode, 'high');
  const frozen = model.plan();
  assert.equal(selectedEffort(frozen, 'read'), 'high');
  assert.equal(selectedEffort(frozen), 'high');
  assert.deepEqual((await capture({ ...config, effortMode: 'low' })).map(b => b.reasoning_effort), ['low', 'low']);
  assert.throws(() => model.update({ ...settings, effortMode: 'low' }), { code: 'VERSION_CONFLICT' });
  assert.throws(() => model.update({ ...settings, expectedRevision: 1, apiKey: 'other', effortMode: 'high' }), { code: 'MODEL_CONFIG' });
  model.rejectEffort(model.identify().identity);
  assert.equal(model.read().effortLevels, undefined);
  assert.equal(selectedEffort(model.plan('high')), undefined);
  assert.equal(selectedEffort({ ...frozen, useDefault: true }), undefined);
  assert.equal(model.update({ ...settings, expectedRevision: 1, model: 'unknown' }).effortMode, undefined);
  assert.equal(selectedEffort(frozen), 'high');
});

test('Claude only uses declared levels, without manual thinking or budget fields', async () => {
  const sent: Record<string, unknown>[] = [];
  const model = new CreationModel(undefined, { ...config, provider: 'anthropic', baseUrl: modelProviders.anthropic.baseUrl }, async (_, init) => {
    if (!init?.body) {
      assert.equal(new Headers(init?.headers).get('x-api-key'), config.apiKey);
      return Response.json({ data: [{ id: config.model, capabilities: {
        effort: { supported: true, high: { supported: true }, low: { supported: false } },
      } }], has_more: false });
    }
    sent.push(JSON.parse(String(init.body)));
    return new Response('', { status: 503 });
  });
  assert.equal(model.plan('high').high, undefined);
  await model.discover({ expectedRevision: 0, provider: 'anthropic' });
  for (const target of ['high', 'low'] as const) {
    await assert.rejects(model.adapter(undefined, model.plan(target)).getResponse({
      modelSettings: {}, input: 'test', tools: [], handoffs: [], outputType: 'text', tracing: false,
    }), { code: 'MODEL_HTTP' });
  }
  assert.deepEqual(sent.map(b => b.output_config), [{ effort: 'high' }, undefined]);
  assert.ok(sent.every(b => !b.thinking && !b.reasoning_effort));
});

test('native generation uses either a budget or a level; custom rules bind to an exact endpoint', async () => {
  const gemini = { ...config, provider: 'google' as const, baseUrl: modelProviders.google.baseUrl };
  const levels = await capture({ ...gemini, model: 'models/gemini-3-flash-preview' });
  assert.deepEqual(levels.map(b => b.generationConfig), [
    { thinkingConfig: { thinkingLevel: 'LOW' } }, { thinkingConfig: { thinkingLevel: 'HIGH' } },
  ]);
  const budget = await capture({ ...gemini, model: 'gemini-2.5-flash' });
  assert.deepEqual(budget.map(b => b.generationConfig), [
    { thinkingConfig: { thinkingBudget: 1024 } }, { thinkingConfig: { thinkingBudget: 4096 } },
  ]);
  const gateway = { ...config, provider: 'custom' as const, model: 'hy3', baseUrl: 'https://tokenhub.tencentmaas.com/v1/chat/completions' };
  assert.deepEqual((await capture(gateway)).map(b => b.reasoning_effort), ['low', 'high']);
  for (const conn of [{ ...gateway, baseUrl: 'https://elsewhere.invalid/v1' }, { ...gemini, model: 'gemini-2.5-flash-lite' },
    { ...config, provider: 'zhipu' as const, baseUrl: modelProviders.zhipu.baseUrl, model: 'glm-5' }]) {
    assert.ok((await capture(conn)).every(b => !b.reasoning_effort && !b.thinking && !b.generationConfig));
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
