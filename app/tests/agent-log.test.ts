import { AppError } from '../backend/core/errors.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { AgentLog, logEvent, recordAgentRun } from '../backend/server/agent-log.ts';
import { CreationModel } from '../backend/server/creation-model.ts';
import { runTextAgent } from '../backend/server/agent-runtime.ts';
import type { AgentTask } from '../contracts/collaboration.ts';
import { agentLogSchema } from '../contracts/agent-log.ts';
import Database from 'better-sqlite3';
import { TaskUsage } from '../backend/server/agent-usage.ts';

const settings = { provider: 'custom' as const, baseUrl: 'https://private.invalid', revision: 4,
  configured: true, model: 'fixture-model', usesApiKey: true };

test('concurrent SDK runs keep input, responses and failures scoped to the right task and server', async () => {
  const log = new AgentLog();
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const results = await Promise.allSettled(ids.map((id, index) => {
    const model = new CreationModel(undefined, { ...settings, apiKey: 'private-credential' }, async () => {
      await nextTick();
      if (index) return new Response('private-http-body', { status: 401 });
      const frame = { choices: [{ delta: { content: 'visible-reply', reasoning_content: 'private-reasoning' }, finish_reason: 'stop' }] };
      return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    });
    return log.scope(id, settings, () => runTextAgent(model.adapter(), 'Connection check', 'system-text', 'prompt-' + index));
  }));
  assert.deepEqual(results.map(item => item.status), ['fulfilled', 'rejected']);
  const full = agentLogSchema.parse(log.export('full', []));
  assert.equal(full.runs.length, 2);
  for (const [i, id] of ids.entries()) {
    const run = full.runs.find(item => item.taskId === id)!;
    assert.equal(run.httpStatus, i ? 401 : 200);
    assert.equal(run.usage?.httpAttempts,1);
    assert.equal(run.usage?.failures,i);
    assert.equal(run.usage?.inputTokens,null);
    assert.equal(run.usage?.measured,0);
    assert.ok(run.usage!.bytesSent>0);
    assert.equal(run.status, i ? 'failed' : 'completed');
    const end = run.details?.find(event => event.event === 'stream_end')?.data as { bytesReceived: number; elapsedMs: number };
    assert.equal(end.bytesReceived, run.bytesReceived);
    assert.ok(end.elapsedMs >= 0);
    assert.equal(run.errorCode, i ? 'MODEL_HTTP' : undefined);
    assert.ok(JSON.stringify(run).includes('prompt-' + i));
    assert.ok(!JSON.stringify(run).includes('prompt-' + (1 - i)));
  }
  assert.match(JSON.stringify(full), /visible-reply/);
  assert.doesNotMatch(JSON.stringify(full), /private-|private[.]invalid/);
  assert.doesNotMatch(JSON.stringify(log.export('summary', [])), /system-text|prompt-|visible-reply|fixture-model|details/);
  assert.equal(new AgentLog().export('full', []).runs.length, 0);
});

test('native usage is cumulative per response, survives reopening and contains no prompt data', async () => {
  const db = new Database(':memory:');
  const log = new AgentLog(new TaskUsage(db));
  const id = crypto.randomUUID();
  let sent = 0;
  try {
    for (const provider of ['anthropic','google'] as const) {
      const frames = provider==='anthropic' ? [
        {type:'message_start',message:{usage:{input_tokens:10,cache_read_input_tokens:2,cache_creation_input_tokens:1}}},
        {type:'content_block_start',index:0,content_block:{type:'text',text:'fixture-answer'}},
        {type:'message_delta',delta:{},usage:{output_tokens:2}},
        {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:4}},{type:'message_stop'}
      ] : [
        {candidates:[{content:{parts:[{text:'fixture-answer'}]}}],usageMetadata:{promptTokenCount:7,candidatesTokenCount:1}},
        {candidates:[{finishReason:'STOP'}],usageMetadata:{promptTokenCount:7,candidatesTokenCount:2,thoughtsTokenCount:1,cachedContentTokenCount:3}},
      ];
      const model = new CreationModel(undefined,undefined,async (_,init)=>{
        sent += Buffer.byteLength(String(init?.body));
        return new Response(frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
      });
      model.update({provider,model:'fixture',apiKey:'fixture-secret',expectedRevision:0});
      await log.scope(id,model.read(),()=>runTextAgent(model.adapter(),'test','fixture-system','fixture-question'));
    }
    log.redactTask(id);
    const reopened = new Database(db.serialize());
    try {
      const usage = new TaskUsage(reopened).read(id)!;
      assert.deepEqual([usage.requests,usage.completed,usage.httpAttempts,usage.measured,usage.bytesSent],[2,2,2,2,sent]);
      assert.deepEqual([usage.inputTokens,usage.outputTokens,usage.cachedTokens],[20,7,5]);
      assert.doesNotMatch(JSON.stringify(reopened.prepare('SELECT * FROM agent_usage').all()),/fixture/);
    } finally {reopened.close();}
  } finally {db.close();}
});

test('conversation export keeps all matching tasks and only their retained runs', async () => {
  const log = new AgentLog();
  const worldId = crypto.randomUUID(), sessionId = crypto.randomUUID();
  const task = (world = worldId, session = sessionId): AgentTask => ({
    id: crypto.randomUUID(), sessionId: session, title: '稿件', intent: 'read', reads: [], status: 'failed',
    step: '中断', version: 1, grants: [], needed: [], createdAt: '2026-01-01', updatedAt: '2026-01-02',
    conversation: { worldId: world, prompt: '提问', mode: 'suggest', quotes: [], modelIdentity: 'fixture', expectedModelRevision: 1 },
  });
  const own = Array.from({ length: 102 }, () => task());
  const others = [task(crypto.randomUUID()), task(worldId, crypto.randomUUID())];
  const tasks = [...others, ...own];
  for (const id of [own[101]!.id, ...others.map(t => t.id), undefined]) {
    await log.scope(id, settings, () => recordAgentRun('test', undefined, async () => {
      logEvent('response', { message: id === own[101]!.id ? '本会话' : '其他内容', apiKey: 'credential' });
    }));
  }
  const scope = { worldId, sessionId, taskId: own[101]!.id };
  const scoped = agentLogSchema.parse(log.export('full', tasks, scope));
  assert.equal(log.export('summary', tasks).tasks.length, 100);
  assert.equal(scoped.totalTasks, 102);
  assert.deepEqual(scoped.tasks.map(t => t.id), own.map(t => t.id));
  assert.deepEqual(scoped.runs.map(r => r.taskId), [scope.taskId]);
  assert.match(JSON.stringify(scoped), /本会话/);
  assert.doesNotMatch(JSON.stringify(scoped), /其他内容|credential/);
  for (const other of others) assert.throws(() => log.export('full', tasks, { ...scope, taskId: other.id }), /找不到此任务/);
});

test('diagnostics stay bounded and an unserializable event cannot break execution', async () => {
  const log = new AgentLog();
  await log.scope(undefined, settings, async () => {
    for (let index = 0; index < 201; index++) {
      await recordAgentRun('Connection check', undefined, async () => {
        if (index === 200) {
          logEvent('request', 'a'.repeat(1_600_000));
          logEvent('response', { bad: BigInt(1) });
          logEvent('response', 'last');
        }
      });
    }
  });
  const snapshot = log.export('full', []);
  assert.equal(snapshot.runs.length, 200);
  assert.equal(snapshot.droppedRuns, 1);
  assert.equal(snapshot.runs.at(-1)?.truncated, true);
  assert.equal(snapshot.runs.at(-1)?.details?.at(-1)?.data, 'last');
  assert.equal(snapshot.runs.at(-1)?.status, 'completed');
});

test('a long nested reading keeps the outer tool result and final response when history rolls over', async () => {
  const log = new AgentLog();
  await log.scope(crypto.randomUUID(), settings, () => recordAgentRun('WorldForge Creation', undefined, async () => {
    for (let index = 0; index < 200; index++) {
      await recordAgentRun('Manuscript notes', undefined, async () => logEvent('request', index));
    }
    logEvent('tool_result', 'notes ready');
    logEvent('response', 'final proposal');
  }));
  const snapshot = log.export('full', []);
  assert.equal(snapshot.runs.length, 200);
  assert.equal(snapshot.droppedRuns, 1);
  const parent = snapshot.runs.find(item => item.agent === 'WorldForge Creation');
  assert.deepEqual(parent?.details?.slice(-2).map(event => event.data), ['notes ready', 'final proposal']);
});

test('an active run above the byte budget retains its newest events and reports truncation', async () => {
  const log = new AgentLog();
  await log.scope(undefined, settings, () => recordAgentRun('WorldForge', undefined, async () => {
    for (let i = 0; i < 17; i++) logEvent('request', 'x'.repeat(1_000_000));
    logEvent('response', 'last');
  }));
  const snapshot = log.export('full', []);
  assert.equal(snapshot.droppedRuns, 0);
  assert.equal(snapshot.runs[0]?.truncated, true);
  assert.equal(snapshot.runs[0]?.details?.at(-1)?.data, 'last');
  assert.ok(snapshot.runs[0]!.details!.length < 17);
});

test('an error crossing the byte limit remains available for diagnosis', async () => {
  const log = new AgentLog();
  const cause = new AppError('MODEL_NETWORK', 'x'.repeat(2000), 502);
  await assert.rejects(log.scope(undefined, settings, () => recordAgentRun('WorldForge', undefined, async () => {
    for (let i = 0; i < 16; i++) logEvent('request', 'x'.repeat(999_900));
    throw cause;
  })), cause);
  const snapshot = log.export('full', []);
  assert.equal(snapshot.droppedRuns, 0);
  assert.equal(snapshot.runs[0]?.status, 'failed');
  assert.equal(snapshot.runs[0]?.truncated, true);
  assert.equal(snapshot.runs[0]?.details?.at(-1)?.event, 'error');
});
