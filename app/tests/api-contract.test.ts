import { test } from 'node:test';
import ts from 'typescript';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createApplication } from '../backend/server/http.ts';
import { createWorldForgeClient, ApiClientError } from '../client/index.ts';
import { agentLogSchema } from '../contracts/agent-log.ts';
import { API_VERSION } from '../contracts/api.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
async function start() {
  const dir = await mkdtemp(path.join(tmpdir(), 'worldforge-api-contract-'));
  const app = await createApplication({ dataDir: dir, frontendOrigins: ['http://127.0.0.1:4329'], tickMs: 0 });
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address(); assert(address && typeof address !== 'string');
  return { app, url: `http://127.0.0.1:${address.port}`, async close() { await app.close(); await rm(dir, { recursive: true, force: true }); } };
}

test('independent API supports a framework-free client without serving a frontend', async () => {
  const running = await start();
  try {
    const client = createWorldForgeClient(running.url);
    assert.equal((await client.health()).apiVersion, API_VERSION);
    assert.equal((await fetch(running.url)).status, 404);
    const before = await client.snapshot();
    const saved = await client.save('# 从独立客户端保存', before.document.version);
    assert.equal(saved.version, before.document.version + 1);
    await assert.rejects(() => client.save('旧版不能覆盖', before.document.version), error => error instanceof ApiClientError && error.status === 409 && error.code === 'VERSION_CONFLICT' && Boolean(error.requestId));
    const sample = await client.example();
    assert.equal((await client.workspace()).state.worlds.length, 2);
    assert.deepEqual(await client.execute(sample.command), sample.receipt);
    assert.equal((await client.workspace()).history.length, 1);
  } finally { await running.close(); }
});

test('catalog client accepts a draft without a model and never forwards a stored key to another destination', async () => {
  const running = await start();
  try {
    const client = createWorldForgeClient(running.url);
    const draft = { provider: 'custom' as const, baseUrl: 'https://example.invalid', expectedRevision: 0, apiKey: 'fixture-only-secret' };
    assert.deepEqual(await client.modelCatalog({ ...draft, cachedOnly: true }), { models: [], fetchedAt: 0, stale: true });
    assert.equal((await client.modelSettings()).configured, false);
    await client.saveModelSettings({ ...draft, model: 'fictional' });
    await assert.rejects(client.modelCatalog({ provider: 'custom', baseUrl: 'https://other.invalid', expectedRevision: 1 }),
      e => e instanceof ApiClientError && e.status === 422 && !e.message.includes(draft.apiKey));
    await assert.rejects(client.modelCatalog({ ...draft, cachedOnly: true }), { code: 'VERSION_CONFLICT' });
    assert.ok(!JSON.stringify(await client.modelSettings()).includes(draft.apiKey));
  } finally { await running.close(); }
});

test('agent logs require an explicit mode and allowed origin, and export does not mutate collaboration', async () => {
  const running = await start();
  try {
    const client = createWorldForgeClient(running.url);
    const before = await client.collaboration();
    const post = (body: object, origin = running.url) => fetch(running.url + '/api/agent/log', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await post({})).status, 400);
    const conversation = { worldId: crypto.randomUUID(), sessionId: crypto.randomUUID(), taskId: crypto.randomUUID() };
    assert.equal((await post({ mode: 'full', conversation: { worldId: conversation.worldId } })).status, 400);
    assert.equal((await post({ mode: 'full', conversation })).status, 404);
    assert.equal((await post({ mode: 'full' }, 'https://untrusted.example')).status, 403);
    const response = await post({ mode: 'full' });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const log = agentLogSchema.parse(await response.json());
    assert.equal(log.mode, 'full');
    assert.deepEqual(log.runs, []);
    assert.deepEqual(log.tasks, []);
    assert.equal((await client.exportAgentLog('summary')).mode, 'summary');
    assert.deepEqual(await client.collaboration(), before);
  } finally { await running.close(); }
});

test('explicit frontend origins work with CORS/preflight; other websites remain denied', async () => {
  const running = await start();
  try {
    const origin = 'http://127.0.0.1:4329';
    const response = await fetch(`${running.url}/api/snapshot`, { headers: { Origin: origin, 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(response.status, 200); assert.equal(response.headers.get('access-control-allow-origin'), origin);
    const preflight = await fetch(`${running.url}/api/demo/document`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type' } });
    assert.equal(preflight.status, 204); assert(preflight.headers.get('access-control-allow-methods')?.includes('PUT'));
    const denied = await fetch(`${running.url}/api/snapshot`, { headers: { Origin: 'https://untrusted.example' } });
    assert.equal(denied.status, 403); assert.equal(denied.headers.get('access-control-allow-origin'), null);
  } finally { await running.close(); }
});

test('checked-in OpenAPI equals the live API contract and preserves existing endpoints', async () => {
  const running = await start();
  try {
    const live = await (await fetch(`${running.url}/api/openapi.json`)).json();
    const generated = JSON.parse(await readFile(path.join(root, 'contracts/openapi.json'), 'utf8'));
    assert.deepEqual(live, generated);
    assert.equal(live.info.version, API_VERSION);
    const task = live.paths['/api/agent/state'].get.responses[200].content['application/json'].schema.properties.tasks.items;
    assert.equal(task.properties.retryable.type, 'boolean');
    assert(!task.required.includes('retryable'), 'legacy task responses remain compatible');
    for (const route of ['/api/health', '/api/snapshot', '/api/events', '/api/demo/document', '/api/demo/messages', '/api/demo/tasks/{id}/resume', '/api/core/snapshot', '/api/core/commands', '/api/core/example']) assert(live.paths[route], route);
    assert.equal(live.paths['/api/demo/document'].put.requestBody.content['application/json'].schema.properties.version.type, 'integer');
  } finally { await running.close(); }
});

test('frontend and client depend only on public contracts, with authored styles in CSS files', async () => {
  async function files(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    return (await Promise.all(entries.map(entry => entry.isDirectory() ? files(path.join(directory, entry.name)) : [path.join(directory, entry.name)]))).flat();
  }
  for (const file of [...await files(path.join(root, 'frontend/src')), ...await files(path.join(root, 'client'))].filter(file => /\.tsx?$/.test(file))) {
    const source = await readFile(file, 'utf8');
    assert(!/(?:from\s+|import\s*)['"][^'"]*(?:backend\/|node:|better-sqlite3)/.test(source), file);
    assert(!source.includes('style={{'), file);
  }
});

function sdkConstructors(file: string, source: string) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const constructors: string[] = [];
  const aliases = new Map<string, string>();
  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
        !['@openai/agents', '@openai/agents-core'].includes(statement.moduleSpecifier.text)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const binding of bindings.elements) {
      const name = (binding.propertyName ?? binding.name).text;
      if (file !== 'agent-runtime.ts') assert.ok(name !== 'run' && name !== 'Runner', file + ':' + name);
      aliases.set(binding.name.text, name);
    }
  }
  function visit(node: ts.Node) {
    if (ts.isNewExpression(node)) {
      const name = ts.isIdentifier(node.expression) ? aliases.get(node.expression.text) ?? node.expression.text
        : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : undefined;
      if (name === 'Agent' || name === 'Runner') constructors.push(file + ':' + name);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return constructors;
}

test('SDK guard detects a second generic entry point including aliases and qualified names', () => {
  assert.deepEqual(sdkConstructors('second.ts', `
    import { Agent as Other } from '@openai/agents-core';
    new Agent<TaskContext>({}); new Other<TaskContext>({}); new sdk.Runner();
    // new Agent<TaskContext>({});
  `), ['second.ts:Agent', 'second.ts:Agent', 'second.ts:Runner']);
  assert.throws(() => sdkConstructors('second.ts', "import { run as launch } from '@openai/agents'"), /second.ts:run/);
});

test('product agents and the SDK runner are constructed only in the shared runtime', async () => {
  const directory = path.join(root, 'backend/server');
  const constructors: string[] = [];
  for (const file of await readdir(directory, { recursive: true })) {
    if (!file.endsWith('.ts')) continue;
    const source = await readFile(path.join(directory, file), 'utf8');
    constructors.push(...sdkConstructors(file, source));
  }
  assert.deepEqual(constructors.sort(), ['agent-runtime.ts:Agent', 'agent-runtime.ts:Runner']);
});

test('独立客户端预览与两个标签并发保存，只生效一次',async()=>{
  const running=await start();
  try{
    const client=createWorldForgeClient(running.url);
    const current=await client.prompts();
    const change={token:current.token,changes:{'connection.test':{message:'只回答 OK'}}};
    assert.equal((await client.changePrompts(change)).active!.revision,2);
    assert.equal((await client.prompts()).token,current.token);
    const both=await Promise.allSettled([client.changePrompts(change,true),client.changePrompts(change,true)]);
    assert.equal(both.filter(r=>r.status==='fulfilled').length,1);
    assert.ok(both.some(r=>r.status==='rejected'&&r.reason.status===409));
    assert.deepEqual((await client.prompts()).active!.features,{...current.defaults,...change.changes});
    assert.equal((await client.workspace()).state.worlds.length,0);
  }finally{await running.close();}
});
