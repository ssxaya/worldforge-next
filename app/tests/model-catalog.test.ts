import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CreationModel } from '../backend/server/creation-model.ts';
import { modelProviders } from '../contracts/creation-chat.ts';

const key = 'fixture-only-secret';
const input = { expectedRevision: 0, provider: 'deepseek' as const };
const saved = { provider: input.provider, baseUrl: modelProviders.deepseek.baseUrl, apiKey: key, model: 'demo' };

test('draft discovery has no side effects, authenticates only at the selected endpoint and bounds pagination', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls: string[] = [];
  const model = new CreationModel(undefined, saved, async (url, init) => {
    calls.push(String(url));
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), 'draft');
    if (calls.length === 1) return Response.json({ models: [{ name: 'models/skip', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'page' });
    return Response.json({ models: [{ name: 'models/g', supportedGenerationMethods: ['generateContent'] }, { name: 'models/g' }] });
  });
  model.catalog.attach(dir);
  const before = model.read();
  await assert.rejects(model.discover({ provider: 'custom', baseUrl: 'https://other.invalid', expectedRevision: 0 }), { code: 'MODEL_CONFIG' });
  const result = await model.discover({ provider: 'google', expectedRevision: 0, apiKey: 'draft' });
  assert.deepEqual(result.models.map(m => m.id), ['g']);
  assert.deepEqual(calls, [modelProviders.google.baseUrl + '/models', modelProviders.google.baseUrl + '/models?pageToken=page']);
  assert.deepEqual(model.read(), before);
  assert.deepEqual(readdirSync(dir), []);
});

test('saved catalog deduplicates, restores, survives incomplete pages, expires and clears on auth failures', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'model-capabilities-cache.json');
  writeFileSync(path, '{');
  let count = 0;
  const model = new CreationModel(undefined, saved, async (_, init) => {
    count++;
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + key);
    if (count === 1) return Response.json({ data: [{ id: key }, { id: 'demo', name: key, effort: { supported_levels: ['high', 'low', 'invalid'] } }] });
    if (count === 2) return Response.json({ data: [{ id: 'partial' }], has_more: true, last_id: 'partial' });
    return new Response(key, { status: count === 3 ? 429 : 401 });
  });
  model.catalog.attach(dir);
  const [a, b] = await Promise.all([model.discover(input), model.discover(input)]);
  assert.equal(count, 1);
  assert.deepEqual(a, b);
  assert.deepEqual(a.models.map(m => m.levels), [['low', 'high']]);
  const raw = readFileSync(path, 'utf8');
  assert.ok(!raw.includes(key));
  const cache = JSON.parse(raw);
  cache.data.fetchedAt -= 86400001;
  writeFileSync(path, JSON.stringify(cache));
  model.catalog.attach(dir);
  const fallback = await model.discover(input);
  assert.equal(fallback.stale, true);
  assert.ok(fallback.warning);
  assert.deepEqual(fallback.models, a.models);
  assert.equal(count, 3);
  await assert.rejects(model.discover(input), { code: 'MODEL_CATALOG_AUTH' });
  assert.equal((await model.discover({ ...input, cachedOnly: true })).fetchedAt, 0);
});

test('late responses never cross account changes or overwrite a newer revision', async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const model = new CreationModel(undefined, saved, () => pending);
  const work = model.discover(input);
  const updated = model.update({ ...input, apiKey: 'new-key', model: 'next', effortMode: 'default' });
  finish(Response.json({ data: [{ id: 'old-account' }] }));
  await assert.rejects(work, { code: 'VERSION_CONFLICT' });
  assert.deepEqual((await model.discover({ ...input, expectedRevision: 1, cachedOnly: true })).models, []);
  assert.throws(() => model.update({ ...input, model: 'other' }), { code: 'VERSION_CONFLICT' });
  assert.equal(model.update({ ...input, expectedRevision: 1, model: 'other' }).historyId, updated.historyId);
  assert.equal(model.read().effortMode, 'default');
  assert.notEqual(model.update({ ...input, expectedRevision: 2, model: 'next', apiKey: 'newer' }).historyId, updated.historyId);
});
