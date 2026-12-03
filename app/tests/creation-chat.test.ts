import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { Collaboration } from '../backend/server/collaboration.ts';
import { CreationModel, type ModelCredentials } from '../backend/server/creation-model.ts';
import { WorkspaceRepository } from '../backend/server/workspace.ts';
import { AppError } from '../backend/core/errors.ts';
import { bodyRefs, command, editWorld, encodeText, newWorld, resourceText, titleOf, valuesFor } from '../client/wiki.ts';
import { operations, type AgentAction, type AgentTask, type Policy } from '../contracts/collaboration.ts';
import type { CreationStructure } from '../contracts/creation-chat.ts';
import type { ModelEvent, ModelRequest } from '../contracts/demo.ts';

const config = { baseUrl: 'http://127.0.0.1:9999/v1', model: 'test-model', apiKey: 'fixture-key-only' };

class FixtureModel extends CreationModel {
  readonly requests: ModelRequest[] = [];
  action?: (request: ModelRequest, signal?: AbortSignal) => Promise<void>;
  structure?: CreationStructure;
  constructor() { super(undefined, config); }
  override adapter(identity?: string) {
    super.adapter(identity);
    const fixture = this;
    return { async *stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
      fixture.requests.push(request);
      await fixture.action?.(request, signal);
      if (!request.messages.some(message => message.role === 'tool')) {
        yield { type: 'tool', index: 0, id: 'read', name: 'read_world', arguments: '{}' };
      } else {
        const containsQuote = request.messages.some(message => message.role === 'tool' && message.content.includes('获准片段'));
        yield { type: 'tool', index: 0, id: 'write', name: 'suggest_blueprint', arguments: JSON.stringify({
          message: containsQuote ? '共创建议，引用了获准片段' : '共创建议', blueprint: '拟保存蓝图', structure: fixture.structure,
        }) };
      }
      yield { type: 'done', reason: 'tool_calls' };
    } };
  }
}

test('structured suggestions are inert until adopted; invalid endpoints and replay cannot partially create content', async () => {
  const f = fixture();
  try {
    f.model.structure = {
      entries: [{ key: 'tower', title: '潮塔', body: '新月时开放', fields: [{ name: '开放时间', value: '新月' }] }, { key: 'keeper', title: '守塔人' }],
      relations: [{ title: '驻守', source: 'keeper', target: 'tower' }], openQuestions: ['塔是谁建的？'],
    };
    const { repo, service, worldId } = f;
    const proposal = f.prepare('suggest');
    service.action(proposal);
    const suggested = await f.wait(proposal.id, task => task.status === 'completed');
    assert.deepEqual(suggested.conversation?.reply?.structure, f.model.structure);
    assert.equal(repo.read().objects.length, 1);
    const adoption = { type: 'task.adopt' as const, proposalId: proposal.id, id: crypto.randomUUID(), structure: f.model.structure };
    assert.throws(() => service.action({ ...adoption, structure: { ...adoption.structure, relations: [{ title: '跨世界', source: 'keeper', target: 'elsewhere' }] } }), /必须指向同一提议/);
    assert.equal(repo.read().objects.length, 1);
    service.action({ type: 'protection.set', target: { kind: 'object', id: worldId }, enabled: true, expectedVersion: 0 });
    const edited = { ...adoption, blueprint: '手动选择的新月蓝图' };
    service.action(edited);
    const waiting = await f.wait(adoption.id, task => task.status === 'waiting');
    assert.equal(repo.read().objects.length, 1);
    f.control('task.approve', waiting);
    await f.wait(adoption.id, task => task.status === 'completed');
    service.action(edited);
    const final = repo.read();
    const tower = final.objects.find(item => titleOf(final, item) === '潮塔')!;
    const keeper = final.objects.find(item => titleOf(final, item) === '守塔人')!;
    const relation = final.objects.find(item => titleOf(final, item) === '驻守')!;
    assert.deepEqual(valuesFor(final, relation, 'source'), [{ ref: keeper.id }]);
    assert.deepEqual(valuesFor(final, relation, 'target'), [{ ref: tower.id }]);
    assert.deepEqual(tower.fields[final.definitions.find(field => field.name === '开放时间')!.id], ['新月']);
    const body = bodyRefs(final, tower)[0]!;
    assert.equal(resourceText(final, body.resource, body.version), '新月时开放');
    assert.equal(repo.history().filter(record => record.taskId === adoption.id).length, 1);
    assert.throws(() => service.action({ ...edited, id: crypto.randomUUID() }), /草案已更新/);
    const next = f.prepare('suggest');
    service.action(next);
    await f.wait(next.id, task => task.status === 'completed');
    const context = JSON.parse(f.model.requests.at(-1)!.messages.find(message => message.role === 'tool')!.content);
    assert.equal(context.blueprint, '手动选择的新月蓝图');
    assert.deepEqual(context.structure.find((item: { title: string }) => item.title === '驻守'), { title: '驻守', kind: 'relation', fields: [], from: ['守塔人'], to: ['潮塔'] });
  } finally { await f.close(); }
});

function fixture(readPermission: 'allow' | 'ask' = 'allow') {
  const db = new Database(':memory:');
  const repo = new WorkspaceRepository(db);
  const model = new FixtureModel();
  let service = new Collaboration(db, repo, undefined, model);
  const { worldId, command: initial } = newWorld(repo.read(), '我的世界', '起初的草案');
  repo.execute(initial);
  const sessionId = crypto.randomUUID();
  service.action({ type: 'session.create', id: sessionId, name: '共创' });
  const permissions = Object.fromEntries(operations.map(operation => [operation, 'allow'])) as Policy['permissions'];
  service.action({ type: 'policy.update', sessionId, expectedVersion: 0, policy: { configured: true, initiative: 'respond', contribution: 'organize', permissions: { ...permissions, read: readPermission } } });
  function prepare(mode: 'suggest' | 'apply', quotes: Extract<AgentAction, { type: 'task.compose' }>['request']['quotes'] = []) {
    return { type: 'task.compose' as const, id: crypto.randomUUID(), sessionId, request: { worldId, prompt: '共创这份草案', mode, quotes, expectedModelRevision: 0 } };
  }
  function control(type: 'task.approve' | 'task.pause' | 'task.resume' | 'task.cancel', task: AgentTask) {
    service.action({ type, id: task.id, expectedVersion: task.version });
  }
  async function wait(id: string, check: (task: AgentTask) => boolean) {
    for (let n = 0; n < 100; n++) {
      const task = service.task(id);
      if (check(task)) return task;
      await delay(10);
    }
    throw new Error('任务状态不符：' + JSON.stringify(service.task(id)));
  }
  return {
    model, repo, worldId, get service() { return service; }, prepare, wait, control,
    async restart() { await service.stop(); service = new Collaboration(db, repo, undefined, model); },
    async close() { await service.stop(); db.close(); },
  };
}

test('the model gets only authorized current blueprint and exact quoted bytes; approval persists once', async () => {
  const f = fixture('ask');
  try {
    const { repo, service, model, worldId } = f;
    const root = repo.read().objects.find(object => object.id === worldId)!;
    repo.execute(editWorld(repo.read(), root, '', '用户手改后的灵感', false, true, false));
    const id = crypto.randomUUID();
    const file = { type: 'resource.put' as const, id, worldId, path: '资料/旧稿.txt', mime: 'text/plain' };
    repo.execute(command(repo.read(), worldId, [{ ...file, content: encodeText('前缀获准片段后缀') }]));
    repo.execute(command(repo.read(), worldId, [{ ...file, content: encodeText('新版不在引用里') }]));
    const other = newWorld(repo.read(), '其他世界', '');
    repo.execute(other.command);
    assert.throws(() => service.action(f.prepare('suggest', [{ worldId: other.worldId, resourceId: id, version: 1 }])), /只能引用当前世界/);
    assert.throws(() => service.action({ ...f.prepare('suggest'), command: root }), /Unrecognized/);
    service.action({ type: 'protection.set', target: { kind: 'object', id: worldId }, enabled: true, expectedVersion: 0 });
    const action = f.prepare('apply', [{ worldId, resourceId: id, version: 1, start: 2, end: 6 }]);
    service.action(action);
    const reading = await f.wait(action.id, task => task.status === 'waiting' && task.needed.some(item => item.operation === 'read'));
    assert.equal(model.requests.length, 0);
    f.control('task.approve', reading);
    const writing = await f.wait(action.id, task => task.status === 'waiting' && task.needed.some(item => item.protection));
    assert.equal(writing.conversation?.reply?.blueprint, '拟保存蓝图');
    assert.match(writing.conversation?.reply?.message ?? '', /获准片段/);
    assert.equal(model.requests.length, 2);
    const context = JSON.parse(model.requests[1]!.messages.find(message => message.role === 'tool')!.content);
    assert.equal(context.blueprint, '用户手改后的灵感');
    assert.deepEqual(context.quotes, [{ path: '资料/旧稿.txt', version: 1, text: '获准片段' }]);
    assert.equal(repo.history().filter(item => item.taskId === action.id).length, 0);
    await f.restart();
    f.control('task.resume', f.service.task(action.id));
    const reopened = await f.wait(action.id, task => task.status === 'waiting');
    f.control('task.approve', reopened);
    const completed = await f.wait(action.id, task => task.status === 'completed');
    assert.equal(completed.receipt?.operationId, action.id);
    f.service.action(action);
    assert.equal(model.requests.length, 2);
    assert.equal(repo.history().filter(item => item.taskId === action.id).length, 1);
    const final = repo.read(), body = bodyRefs(final, final.objects.find(object => object.id === worldId)!)[0]!;
    assert.equal(resourceText(final, body.resource, body.version), '拟保存蓝图');
    const next = f.prepare('suggest');
    f.service.action(next);
    f.control('task.approve', await f.wait(next.id, task => task.status === 'waiting'));
    await f.wait(next.id, task => task.status === 'completed');
    assert(!JSON.stringify(model.requests.slice(2)).includes('获准片段'));
    assert(!JSON.stringify(model.requests.slice(2)).includes('共创建议'));
  } finally { await f.close(); }
});

test('model failure retries the same task and concurrent user edits prevent a stale blueprint write', async () => {
  const f = fixture();
  try {
    const { service, repo, model, worldId } = f;
    let fail = true;
    model.action = async request => {
      if (fail) { fail = false; throw new AppError('MODEL_NETWORK', '模型连接中断。', 502); }
      if (request.messages.some(message => message.role === 'tool')) {
        const state = repo.read(), root = state.objects.find(object => object.id === worldId)!;
        repo.execute(editWorld(state, root, '', '模型回复前的用户修改', false, true, false));
      }
    };
    const write = f.prepare('apply');
    service.action(write);
    const interrupted = await f.wait(write.id, task => task.status === 'failed');
    assert(interrupted.retryable);
    f.control('task.resume', interrupted);
    const conflict = await f.wait(write.id, task => task.status === 'conflict');
    assert.equal(conflict.conversation?.reply?.blueprint, '拟保存蓝图');
    assert.equal(repo.history().filter(item => item.taskId === write.id).length, 0);
    model.action = undefined;
    const read = f.prepare('suggest');
    service.action(read);
    const completed = await f.wait(read.id, task => task.status === 'completed');
    assert(completed.conversation?.reply);
    assert.equal(completed.receipt, undefined);
    assert.equal(repo.history().filter(item => item.taskId === read.id).length, 0);
  } finally { await f.close(); }
});

test('pausing a streaming request stops the model and an explicit resume applies at most once', async () => {
  const f = fixture();
  try {
    const { service, repo, model } = f;
    let signalStarted!: () => void, signalAborted!: () => void;
    const started = new Promise<void>(resolve => { signalStarted = resolve; });
    const aborted = new Promise<void>(resolve => { signalAborted = resolve; });
    model.action = async (_request, signal) => {
      signalStarted();
      await new Promise<void>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          signalAborted();
          reject(new AppError('MODEL_ABORTED', '模型请求已停止。', 502));
        }, { once: true });
      });
    };
    const action = f.prepare('apply');
    service.action(action);
    await started;
    f.control('task.pause', service.task(action.id));
    await aborted;
    assert.equal(service.task(action.id).status, 'paused');
    assert.equal(repo.history().filter(item => item.taskId === action.id).length, 0);
    model.action = undefined;
    f.control('task.resume', service.task(action.id));
    await f.wait(action.id, task => task.status === 'completed');
    assert.equal(repo.history().filter(item => item.taskId === action.id).length, 1);
  } finally { await f.close(); }
});

test('credential storage reloads the private key but settings only expose public metadata', () => {
  let storage: ReturnType<ModelCredentials['load']>;
  const credentials: ModelCredentials = { load: () => storage, save: input => { storage = input; } };
  const model = new CreationModel(credentials);
  const current = model.update({ ...config, expectedRevision: 0 });
  const reopened = new CreationModel(credentials);
  assert.deepEqual(reopened.read(), current);
  assert(!JSON.stringify(current).includes(config.apiKey));
  assert.equal(storage?.config.apiKey, config.apiKey);
  assert.throws(() => reopened.update({ baseUrl: 'https://example.invalid/v1', model: 'x', expectedRevision: 1 }), /填写模型密钥/);
  assert.throws(() => reopened.update({ baseUrl: 'http://example.invalid/v1', model: 'x', apiKey: 'test', expectedRevision: 1 }), /HTTPS/);
});
