import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { setImmediate as flushStream } from 'node:timers/promises';
import { CreationModel, type ModelCredentials } from '../backend/server/creation-model.ts';
import { askCreationModel } from '../backend/server/creation-work.ts';
import { openAIModel } from '../backend/server/openai-model.ts';
import { ClaudeAdapter } from '../backend/server/claude-adapter.ts';
import type { ModelRequest } from '@openai/agents-core';
import { modelProviders, type ModelProvider } from '../contracts/creation-chat.ts';
import type { AgentTask } from '../contracts/collaboration.ts';

const sdkRequest: ModelRequest = { input: '测试', modelSettings: {}, tools: [], handoffs: [], outputType: 'text', tracing: false };

function sse(...frames: (object | '[DONE]')[]) {
  return new Response(frames.map(frame => 'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\n\n').join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function collect<T>(stream: AsyncIterable<T>) {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

test('chat envelopes above 4 MB do not truncate a small reply, but oversized deltas still fail', async () => {
  const config = { baseUrl: 'https://fixture.invalid', apiKey: '', model: 'fixture' };
  const frame = { id: 'chatcmpl-' + 'a'.repeat(48), object: 'chat.completion.chunk', created: 1234567890,
    model: 'fixture', system_fingerprint: 'fp_' + 'b'.repeat(32),
    choices: [{ index: 0, delta: { reasoning_content: '思' }, logprobs: null, finish_reason: null }] };
  const batch = new TextEncoder().encode(('data: ' + JSON.stringify(frame) + '\n\n').repeat(200));
  assert.ok(batch.length * 80 > 4_000_000);
  const adapter = openAIModel(config, async () => new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < 80; i++) controller.enqueue(batch);
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } }));
  const reply = await adapter.getResponse(sdkRequest);
  assert.ok(reply.output.some(item => item.type === 'message' && item.role === 'assistant' &&
    item.content.some(part => part.type === 'output_text' && part.text === '完成')));

  const large = { choices: [{ delta: { reasoning_content: 'x'.repeat(850_000) } }] };
  const excessive = openAIModel(config, async () => sse(...Array(5).fill(large), '[DONE]'));
  await assert.rejects(excessive.getResponse(sdkRequest), { code: 'MODEL_PROTOCOL', message: '模型回复超过大小限制。' });
});

test('chat framing alone cannot exceed the transport limit', async () => {
  const comment = new TextEncoder().encode(': ' + 'x'.repeat(500_000) + '\n\n');
  let sent = 0;
  const adapter = openAIModel({ baseUrl: 'https://fixture.invalid', apiKey: '', model: 'fixture' }, async () =>
    new Response(new ReadableStream({
      pull(controller) {
        if (++sent > 70) controller.close();
        else controller.enqueue(comment);
      },
    }), { headers: { 'content-type': 'text/event-stream' } }));
  await assert.rejects(adapter.getResponse(sdkRequest), { code: 'MODEL_PROTOCOL', message: '模型消息流超过传输大小限制。' });
  assert.ok(sent < 70);
});

test('DeepSeek reasoning and tool output keep an active stream alive beyond six minutes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { fetcher, send } = streamFixture();
  const adapter = openAIModel({ baseUrl: 'https://fixture.invalid', apiKey: '', model: 'fixture' }, fetcher);
  const reply = collect(adapter.getStreamedResponse(sdkRequest));
  await flushStream();
  for (let i = 0; i < 7; i++) {
    t.mock.timers.tick(60_000);
    send({ choices: [{ delta: { reasoning_content: '继续' } }] });
    await flushStream();
  }
  t.mock.timers.tick(60_000);
  send({ choices: [{ delta: { tool_calls: [{ id: 'call', function: { name: 'read_world', arguments: '{' } }] } }] });
  await flushStream();
  t.mock.timers.tick(60_000);
  send({ choices: [{ delta: { tool_calls: [{ function: { arguments: '}' } }] }, finish_reason: 'tool_calls' }] });
  send('[DONE]');
  const events = await reply;
  const call = events.find(event => event.type === 'response_done')?.response.output.find(item => item.type === 'function_call');
  assert.equal(call?.name, 'read_world');
  assert.equal(call?.arguments, '{}');
});

test('connection heartbeats and empty frames do not prevent an idle timeout, and stop still cancels', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { fetcher, send, writeComment } = streamFixture();
  const config = { baseUrl: 'https://fixture.invalid', apiKey: '', model: 'fixture' };
  const chat = openAIModel(config, fetcher);
  const claude = new ClaudeAdapter(config, fetcher);
  const responses = openAIModel({ ...config, provider: 'openai' }, fetcher);
  const chatTimeout = assert.rejects(collect(chat.getStreamedResponse(sdkRequest)), { code: 'MODEL_TIMEOUT' });
  await flushStream();
  t.mock.timers.tick(60_000);
  writeComment();
  send({ choices: [{ delta: { role: 'assistant', content: '', reasoning_content: '' } }] });
  send({ choices: [{ delta: {}, finish_reason: 'stop' }] });
  await flushStream();
  t.mock.timers.tick(30_000);
  await chatTimeout;

  const claudeTimeout = assert.rejects(collect(claude.stream({ messages: [] })), { code: 'MODEL_TIMEOUT' });
  await flushStream();
  t.mock.timers.tick(60_000);
  send({ type: 'ping' });
  await flushStream();
  t.mock.timers.tick(30_000);
  await claudeTimeout;

  const openAiTimeout = assert.rejects(collect(responses.getStreamedResponse(sdkRequest)), { code: 'MODEL_TIMEOUT' });
  await flushStream();
  t.mock.timers.tick(60_000);
  send({ type: 'response.output_item.done', item: { type: 'reasoning', encrypted_content: 'opaque-fixture' } });
  await flushStream();
  t.mock.timers.tick(60_000);
  send({ type: 'gateway.ping.delta', delta: 'heartbeat' });
  await flushStream();
  t.mock.timers.tick(30_000);
  await openAiTimeout;

  const stop = new AbortController();
  const cancelled = assert.rejects(collect(chat.getStreamedResponse({ ...sdkRequest, signal: stop.signal })), { code: 'MODEL_ABORTED' });
  await flushStream();
  stop.abort();
  await cancelled;
});

function streamFixture() {
  const encoder = new TextEncoder();
  let write!: (text: string) => void;
  const fetcher: typeof fetch = async (_url, init) => new Response(new ReadableStream({
    start(controller) {
      write = text => controller.enqueue(encoder.encode(text));
      init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason), { once: true });
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
  return {
    fetcher,
    send: (frame: object | '[DONE]') => write(`data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`),
    writeComment: () => write(': keepalive\n\n'),
  };
}

const provided = {
  deepseek: { path: 'https://api.deepseek.com/chat/completions', model: 'deepseek-fixture' },
  zhipu: { path: 'https://open.bigmodel.cn/api/paas/v4/chat/completions', model: 'glm-fixture' },
} as const;

const proposal = { message: '建议已准备', blueprint: '星钟指引夜航。' };
async function runComposition(model: CreationModel, onRead?: () => void) {
  const request = { worldId: crypto.randomUUID(), prompt: '整理蓝图', mode: 'suggest' as const, quotes: [], expectedModelRevision: 1, modelIdentity: model.identify().identity };
  const task = { conversation: request } as unknown as AgentTask;
  return askCreationModel(model.adapter(), task, request, () => {
    onRead?.();
    return { world: '星湾', blueprint: '旧蓝图', quotes: [], structure: [], structureCoverage:{included:0,partial:false} };
  }, [], new AbortController().signal);
}

for (const provider of Object.keys(provided) as (keyof typeof provided)[]) {
  test(`${provider} uses the official Chat Completions endpoint and round-trips the world tool`, async () => {
    let calls = 0;
    const { model, path } = provided[provider];
    const api = new CreationModel(undefined, undefined, async (url, init) => {
      assert.equal(String(url), path);
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-key');
      assert.equal(init?.redirect, 'error');
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, model);
      assert.equal(body.messages.find((item: { role: string }) => item.role === 'user').content, '整理蓝图');
      assert.equal(body.tools[0].function.name, 'read_world');
      calls++;
      if (calls === 1) return sse({ choices: [{ delta: {
        reasoning_content: 'private-provider-continuation',
        tool_calls: [{ id: 'read', function: { name: 'read_world', arguments: '{}' } }],
      }, finish_reason: 'tool_calls' }] }, '[DONE]');
      assert.equal(body.messages.at(-1).tool_call_id, 'read');
      assert.equal(JSON.parse(body.messages.at(-1).content).blueprint, '旧蓝图');
      assert.equal(body.messages.at(-2).reasoning_content, 'private-provider-continuation');
      return sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'write', function: { name: 'suggest_blueprint', arguments: JSON.stringify(proposal) } }] }, finish_reason: 'tool_calls' }] }, '[DONE]');
    });
    api.update({ provider, model, apiKey: 'fixture-key', expectedRevision: 0 });
    assert.deepEqual(await runComposition(api), proposal);
    assert.equal(calls, 2);
  });
}

for (const failure of ['cancelled','truncated','rate-limited'] as const) {
  test('Responses stops before tool dispatch on '+failure,async()=>{
    let calls=0, reads=0;
    const api=new CreationModel(undefined,undefined,async()=>{
      calls++;
      if(failure==='rate-limited') return new Response('busy',{status:429,headers:{'retry-after':'0'}});
      const item={type:'function_call',id:'fc_1',call_id:'call_1',name:'read_world',arguments:'{}',status:'completed'};
      return failure==='cancelled' ?
        sse({type:'response.completed',response:{id:'resp_1',status:'cancelled',output:[item]}}) :
        sse({type:'response.output_item.added',item},{type:'response.function_call_arguments.delta',delta:'{'});
    });
    api.update({provider:'openai',model:'gpt-fixture',apiKey:'fixture-key',expectedRevision:0});
    await assert.rejects(runComposition(api,()=>{reads++;}), (e:unknown)=>
      e instanceof Error && 'code' in e && (failure==='rate-limited' ? e.code==='MODEL_HTTP' : String(e.code).startsWith('MODEL_')));
    assert.equal(calls,1);
    assert.equal(reads,0);
  });
}

test('OpenAI Responses replays finalized tool and encrypted reasoning items without stored responses', async () => {
  const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [], encrypted_content: 'private-fixture-continuation' };
  const read = { type: 'function_call', id: 'fc_read', call_id: 'call_read', name: 'read_world', arguments: '{}', status: 'completed' };
  let calls = 0;
  const api = new CreationModel(undefined, undefined, async (url, init) => {
    assert.equal(String(url), 'https://api.openai.com/v1/responses');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-key');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.store, false);
    assert.equal(body.model, 'gpt-fixture');
    assert.equal(body.tools[0].name, 'read_world');
    assert.equal(body.tools[0].strict, false);
    assert.equal(typeof body.instructions, 'string');
    calls++;
    if (calls === 1) return sse(
      { type: 'response.output_item.added', item: { ...reasoning, encrypted_content: 'in-progress' } },
      { type: 'response.completed', response: { id: 'resp_' + calls, status: 'completed', output: [reasoning, read] } },
    );
    assert.deepEqual(body.input.slice(-3, -1), [reasoning, read]);
    assert.equal(body.input.at(-1).type, 'function_call_output');
    assert.equal(body.input.at(-1).call_id, 'call_read');
    assert.equal(JSON.parse(body.input.at(-1).output).blueprint, '旧蓝图');
    return sse({ type: 'response.completed', response: { id: 'resp_' + calls, status: 'completed', output: [
      { type: 'function_call', id: 'fc_write', call_id: 'call_write', name: 'suggest_blueprint', arguments: JSON.stringify(proposal), status: 'completed' },
    ] } });
  });
  api.update({ provider: 'openai', model: 'gpt-fixture', apiKey: 'fixture-key', expectedRevision: 0 });
  assert.deepEqual(await runComposition(api), proposal);
  assert.equal(calls, 2);
});

test('Claude Messages sends tool results and preserves the signed block only within its exchange', async () => {
  const thinking = { type: 'thinking', thinking: 'provider fixture', signature: 'fixture-signature' };
  let calls = 0;
  const api = new CreationModel(undefined, undefined, async (url, init) => {
    assert.equal(String(url), 'https://api.anthropic.com/v1/messages');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('x-api-key'), 'fixture-key');
    assert.equal(headers.get('anthropic-version'), '2023-06-01');
    assert.equal(headers.get('authorization'), null);
    const body = JSON.parse(String(init?.body));
    assert.equal(body.tools[0].input_schema.type, 'object');
    assert.equal(typeof body.system, 'string');
    assert.equal(body.messages[0].role, 'user');
    calls++;
    if (calls === 1) return sse(
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: thinking.thinking } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: thinking.signature } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_read', name: 'read_world', input: {} } },
      { type: 'content_block_stop', index: 1 }, { type: 'message_delta', delta: { stop_reason: 'tool_use' } }, { type: 'message_stop' },
    );
    assert.deepEqual(body.messages.at(-2).content[0], thinking);
    assert.equal(body.messages.at(-1).content[0].tool_use_id, 'toolu_read');
    assert.match(body.messages.at(-1).content[0].content, /旧蓝图/);
    const args = JSON.stringify(proposal);
    return sse(
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_write', name: 'suggest_blueprint', input: {} } },
      ...[args.slice(0, 12), args.slice(12)].map(part => ({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: part } })),
      { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'tool_use' } }, { type: 'message_stop' },
    );
  });
  api.update({ provider: 'anthropic', model: 'claude-fixture', apiKey: 'fixture-key', expectedRevision: 0 });
  assert.deepEqual(await runComposition(api), proposal);
  assert.equal(calls, 2);
});

test('Gemini uses native generation and returns the exact function call signature', async () => {
  const part = { functionCall: { name: 'read_world', args: {} }, thoughtSignature: 'fixture-thought-signature' };
  let calls = 0;
  const api = new CreationModel(undefined, undefined, async (url, init) => {
    assert.equal(String(url), 'https://generativelanguage.googleapis.com/v1beta/models/gemini-fixture:streamGenerateContent?alt=sse');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('x-goog-api-key'), 'fixture-key');
    assert.equal(headers.get('authorization'), null);
    const body = JSON.parse(String(init?.body));
    assert.equal(body.tools[0].functionDeclarations[0].parametersJsonSchema.type, 'object');
    assert.equal(typeof body.systemInstruction.parts[0].text, 'string');
    calls++;
    if (calls === 1) return sse(
      { candidates: [{ content: { parts: [{ thought: true, text: '未展示的推理' }, part] } }] },
      { candidates: [{ finishReason: 'STOP' }] },
    );
    assert.deepEqual(body.contents.at(-2).parts[1], part);
    assert.deepEqual(body.contents.at(-1).parts[0], { functionResponse: {
      name: 'read_world', response: { result: JSON.stringify({ world: '星湾', blueprint: '旧蓝图', quotes: [], structure: [], structureCoverage:{included:0,partial:false} }) },
    } });
    return sse({ candidates: [{ content: { parts: [{ functionCall: { id: 'write-id', name: 'suggest_blueprint', args: proposal } }] }, finishReason: 'STOP' }] });
  });
  api.update({ provider: 'google', model: 'models/gemini-fixture', apiKey: 'fixture-key', expectedRevision: 0 });
  assert.deepEqual(await runComposition(api), proposal);
  assert.equal(calls, 2);
});

test('Gemini does not accept a complete-looking tool proposal from a blocked response', async () => {
  let calls = 0;
  const api = new CreationModel(undefined, undefined, async () => {
    calls++;
    const functionCall = calls === 1 ? { name: 'read_world', args: {} } : { name: 'suggest_blueprint', args: proposal };
    return sse(
      { candidates: [{ content: { parts: [{ functionCall }] } }] },
      { candidates: [{ finishReason: calls === 1 ? 'STOP' : 'PROHIBITED_CONTENT' }] },
    );
  });
  api.update({ provider: 'google', model: 'gemini-fixture', apiKey: 'fixture-key', expectedRevision: 0 });
  await assert.rejects(() => runComposition(api), { code: 'MODEL_OUTPUT' });
  assert.equal(calls, 2);
});

test('an OpenAI-compatible stream cannot apply an incomplete tool turn with only a DONE marker', async () => {
  let calls = 0;
  const api = new CreationModel(undefined, undefined, async () => {
    calls++;
    const tool = calls === 1 ? { name: 'read_world', arguments: '{}' } : { name: 'suggest_blueprint', arguments: JSON.stringify(proposal) };
    return sse({ choices: [{
      delta: { tool_calls: [{ id: 'tool-' + calls, function: tool }] },
      ...(calls === 1 ? { finish_reason: 'tool_calls' } : {}),
    }] }, '[DONE]');
  });
  api.update({ provider: 'custom', baseUrl: 'http://localhost:9393/v1', model: 'local-fixture', noApiKey: true, expectedRevision: 0 });
  await assert.rejects(() => runComposition(api), { code: 'MODEL_TRUNCATED' });
  assert.equal(calls, 2);
});

test('custom mode supports a complete endpoint and keyless servers while old credentials retain their identity', async () => {
  const previous = { baseUrl: 'https://gateway.example/v1', model: 'existing-model', apiKey: 'old-fixture' };
  let record: ReturnType<ModelCredentials['load']> = { config: previous, revision: 1 };
  const store: ModelCredentials = { load: () => record, save: value => { record = value; } };
  const api = new CreationModel(store, undefined, async (url, init) => {
    assert.equal(String(url), 'http://localhost:9393/prefix/chat/completions');
    assert.equal(new Headers(init?.headers).has('authorization'), false);
    return sse({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }, '[DONE]');
  });
  assert.equal(api.read().provider, 'custom');
  assert.equal(api.identify().identity, createHash('sha256').update(JSON.stringify([previous.baseUrl, previous.model])).digest('hex'));
  for (const provider of Object.keys(modelProviders).filter(provider => provider !== 'custom') as ModelProvider[]) {
    assert.throws(() => api.update({ provider, model: 'fixture', expectedRevision: 1 }), /填写模型密钥/);
  }
  assert.throws(() => api.update({ provider: 'openai', baseUrl: previous.baseUrl, model: 'fixture', apiKey: 'fixture-key', expectedRevision: 1 }), /固定地址/);
  const settings = api.update({ provider: 'custom', baseUrl: 'http://localhost:9393/prefix/chat/completions/', model: 'local-fixture', noApiKey: true, expectedRevision: 1 });
  assert.equal(settings.usesApiKey, false);
  assert.deepEqual(new CreationModel(store).read(), settings);
  assert.deepEqual(await api.probe(), { connected: true });
});

test('a stored official credential is never sent to a changed preset address', () => {
  const previous = { provider: 'anthropic' as const, baseUrl: 'https://old.example/v1', model: 'claude-fixture', apiKey: 'old-fixture' };
  const store: ModelCredentials = { load: () => ({ config: previous, revision: 4 }), save: () => {} };
  const api = new CreationModel(store);
  assert.equal(api.read().baseUrl, previous.baseUrl);
  assert.throws(() => api.adapter(), /地址已更新/);
  assert.throws(() => api.update({ provider: 'anthropic', model: previous.model, expectedRevision: 4 }), /填写模型密钥/);
});

test('a custom gateway can use CR-only SSE line endings', async () => {
  const api = new CreationModel(undefined, undefined, async () => new Response(
    'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\r\rdata: [DONE]\r\r',
    { headers: { 'Content-Type': 'text/event-stream' } },
  ));
  api.update({ provider: 'custom', baseUrl: 'http://localhost:9393', model: 'fixture', noApiKey: true, expectedRevision: 0 });
  assert.deepEqual(await api.probe(), { connected: true });
});

test('a text-only probe cannot execute a tool and a failed request is never retried silently', async () => {
  let requests = 0;
  const model = new CreationModel(undefined, { baseUrl: 'http://localhost:9393', apiKey: '', model: 'fixture' }, async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.tools, undefined);
    if (++requests === 1) return sse({ choices: [{ index: 0, delta: {
      tool_calls: [{ index: 0, id: 'call', function: { name: 'read_world', arguments: '{}' } }],
    }, finish_reason: 'tool_calls' }] }, '[DONE]');
    return new Response('PRIVATE_FIXTURE', { status: 503 });
  });
  await assert.rejects(model.probe(), { code: 'MODEL_PROTOCOL' });
  await assert.rejects(model.probe(), { code: 'MODEL_HTTP', message: '模型服务返回 HTTP 503。' });
  assert.equal(requests, 2);
});

test('creation rejects multiple calls before reading any world content', async () => {
  let reads = 0;
  const model = new CreationModel(undefined, { baseUrl: 'http://localhost:9393', apiKey: '', model: 'fixture' }, async () =>
    sse({ choices: [{ index: 0, delta: {
      tool_calls: [0, 1].map(index => ({ index, id: 'call' + index, function: { name: 'read_world', arguments: '{}' } })),
    }, finish_reason: 'tool_calls' }] }, '[DONE]'));
  await assert.rejects(runComposition(model, () => { reads++; }), { code: 'MODEL_OUTPUT' });
  assert.equal(reads, 0);
});

test('OpenAI incomplete responses cannot supply a tool result even when the arguments look complete', async () => {
  let requests = 0;
  const api = new CreationModel(undefined, undefined, async () => {
    requests++;
    return sse({ type: 'response.incomplete', response: { id: 'resp_1', status: 'incomplete', output: [
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'read_world', arguments: '{}', status: 'completed' },
    ] } });
  });
  api.update({ provider: 'openai', model: 'gpt-fixture', apiKey: 'fixture-key', expectedRevision: 0 });
  await assert.rejects(runComposition(api), { code: 'MODEL_OUTPUT' });
  assert.equal(requests, 1);
});

test('compatible gateways can restart tool numbering on each turn without losing the suggestion', async () => {
  let round = 0;
  const api = new CreationModel(undefined, { baseUrl: 'http://localhost:9393', apiKey: '', model: 'fixture' }, async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    if (++round === 2) {
      assert.equal(body.messages.at(-2).tool_calls[0].id, 'tool-1');
      assert.equal(body.messages.at(-1).tool_call_id, 'tool-1');
    }
    assert.ok(round <= 2);
    const fn = round === 1 ? { name: 'read_world', arguments: '{}' } : { name: 'suggest_blueprint', arguments: JSON.stringify(proposal) };
    return sse({ choices: [{ delta: { tool_calls: [{ id: 'tool-1', function: fn }] }, finish_reason: 'tool_calls' }] }, '[DONE]');
  });
  assert.deepEqual(await runComposition(api), proposal);
  assert.equal(round, 2);
});
