import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { makeExample } from '../backend/core/example.ts';
import { initialPolicy } from '../backend/core/authorization.ts';
import { WorkspaceRepository, type CommitStage } from '../backend/server/workspace.ts';
import { recover, recoveryResultSchema } from '../backend/server/recovery.ts';
import type { AgentTask, CollaborationView } from '../contracts/collaboration.ts';
import type { Change, HistoryRecord } from '../contracts/workspace.ts';
import type { RecoveryRequest, RecoveryScope } from '../contracts/recovery.ts';

function setup(t: TestContext) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  let failure: CommitStage | undefined;
  const workspace = new WorkspaceRepository(db, undefined, stage => {
    if (stage === failure) { failure = undefined; throw Error('disconnect'); }
  });
  const { command, ids } = makeExample(0);
  workspace.execute(command);
  const worldId = ids.worldA!, sessionId = randomUUID();
  const view: CollaborationView = { eventId: 0, defaults: initialPolicy(), tasks: [], protections: [],
    sessions: [{ id: sessionId, policy: initialPolicy(), name: '雾港' }] };
  const write = (changes: Change[], taskId?: string) => {
    const input = { operationId: randomUUID(), baseRevision: workspace.queries.revision(), worldId, changes };
    const result = workspace.commit(workspace.prepare(input, taskId ? { actor: 'agent', taskId } : undefined));
    if (taskId) {
      const task: AgentTask = { id: taskId, sessionId, title: '雾港', intent: 'change', step: '', createdAt: '', updatedAt: '',
        reads: [], grants: [], needed: [], status: 'completed', version: 2, command: input, receipt: result };
      view.tasks.push(task);
    }
    return input.operationId;
  };
  function request(scope: RecoveryScope, selection?: RecoveryRequest['selection']): RecoveryRequest {
    return { worldId, operationId: randomUUID(), scope, selection };
  }
  const run = (q: RecoveryRequest) => recoveryResultSchema.parse(recover(workspace, view, q));
  const confirm = (q: RecoveryRequest) => {
    const preview = run(q);
    assert(preview.token, JSON.stringify(preview.blockers));
    return { ...q, confirm: preview.token };
  };
  return { workspace, db, view, ids, worldId, write, request, sessionId, run, confirm, fault: (stage: CommitStage) => { failure = stage; } };
}

test('雾港：任务字段撤回保留后写内容，展示引用和阅读，确认绑定预览，重试只返回原回执', t => {
  const { workspace, db, view, ids, write, run, request, confirm, worldId } = setup(t);
  const taskId = randomUUID(), id = ids.alice!, fieldId = ids.name!;
  const op = write([{ type: 'object.update', id, set: { [fieldId]: ['顾岚'], [ids.score!]: [19] } }], taskId);
  const later = write([{ type: 'object.update', id, set: { [ids.score!]: [24] } }]);
  // Exercise a later archived task without depending on a running model.
  const sources: HistoryRecord['sources'] = [{ kind: 'object', id, usage: 'citation' }, { kind: 'field', id: fieldId, usage: 'read' }];
  db.prepare("UPDATE core_history SET data=json_set(data,'$.sources',json(?),'$.worldId',?) WHERE operationId=?").run(JSON.stringify(sources), worldId, later);
  const q = request({ kind: 'task', id: taskId });
  assert.match(run(q).blockers.join(), /后来/);
  assert.equal(run(q).token, undefined);
  assert.equal(workspace.queries.revision(), 3);
  const edit = { ...q, selection: [{ id, fieldId }] };
  const preview = run(edit);
  assert.equal(preview.items.length, 1);
  assert.match(preview.warnings.join(), /引用过/);
  assert.match(preview.warnings.join(), /阅读过/);
  assert.throws(() => run({ ...q, confirm: preview.token }), /重新预览/);
  assert.throws(() => run({ ...edit, worldId: ids.worldB! }), /未找到/);
  assert.throws(() => run({ ...edit, selection: [{ id: ids.bob! }] }), /未找到/);
  assert.throws(() => run({ ...edit, scope: { kind: 'task', id: randomUUID() } }), /未找到/);
  const submitted = confirm(edit);
  const receipt = run(submitted).receipt!;
  assert.equal(receipt.revision, 4);
  assert.deepEqual(recover(new WorkspaceRepository(db), view, submitted).receipt, receipt);
  assert.throws(() => run({ ...submitted, selection: [{ id }] }), /操作编号/);
  assert.equal(workspace.queries.revision(), 4);
  const person = workspace.read().objects.find(o => o.id === id)!;
  assert.deepEqual(person.fields[fieldId], ['艾琳']);
  assert.deepEqual(person.fields[ids.score!], [24]);
  assert.deepEqual(workspace.history()[0]!.recovery?.operations, [op]);
  assert.equal(run(request(q.scope, edit.selection)).items[0]!.state, 'unchanged');
});

test('同世界编号被占用时，手动、批量、任务与恢复执行相同的唯一性规则', t => {
  const { workspace, ids, write, request, run, confirm, worldId } = setup(t);
  const fieldId = randomUUID(), id = ids.alice!, taskId = randomUUID();
  const set = (id:string, value:string): Change => ({ type:'object.update', id, set:{[fieldId]:[value]} });
  write([
    {type:'definition.put',definition:{id:fieldId,scope:'global',type:'text',name:'编号',marks:[],constraints:{unique:'world'}}},
    set(id,'A'), set(ids.other!,'A'),
  ]);
  const operation = write([set(id,'B')],taskId);
  write([set(ids.bob!,'A')]);
  const input = { operationId:randomUUID(), worldId, baseRevision:workspace.queries.revision(), changes:[set(id,'A')] };
  const conflict = {code:'MODEL_INVALID',details:{path:'objects.'+id+'.fields.'+fieldId}};
  assert.throws(()=>workspace.execute(input),conflict);
  assert.throws(()=>workspace.execute({...input,changes:[...input.changes,set(ids.port!,'C')]}),conflict);
  assert.throws(()=>workspace.prepare(input,{actor:'agent',taskId:randomUUID()}),conflict);
  const q = request({kind:'task',id:taskId},[{id,fieldId}]);
  const blocked = run(q);
  assert.equal(blocked.token,undefined);
  assert.match(blocked.blockers.join(),/无法配套/);
  assert.equal(workspace.queries.revision(),input.baseRevision);
  write([set(ids.bob!,'C')]);
  assert(run(confirm(q)).receipt);
  assert.deepEqual(workspace.read().objects.find(o=>o.id===id)!.fields[fieldId],['A']);
  assert.deepEqual(workspace.history()[0]!.recovery?.operations,[operation]);
});

test('恢复执行必须重验保护、读取和修改权限、预览版本及运行状态', t => {
  const { workspace, view, ids, write, run, request, confirm } = setup(t);
  const id = ids.alice!, fieldId = ids.name!, taskId = randomUUID();
  const op = write([{ type: 'object.update', id, set: { [fieldId]: ['密文'] } }], taskId);
  const q = request({ kind: 'operation', id: op });
  const sent = confirm(q);
  view.protections.push({ target: { kind: 'field', id: fieldId, objectId: id }, enabled: true, key: 'field', version: 1 });
  assert.throws(() => run(sent), /重新预览/);
  assert.doesNotMatch(JSON.stringify(run(q)), /密文/);
  view.protections[0]!.enabled = false;
  assert.throws(() => run(sent), /过期/);
  const policy = view.sessions[0]!.policy;
  policy.configured = true;
  policy.permissions.read = 'deny';
  assert.throws(() => run(q), /权限/);
  policy.permissions.read = 'ask'; policy.permissions.modify = 'deny';
  assert.match(run(q).blockers.join(), /禁止/);
  policy.permissions.modify = 'ask';
  view.tasks[0]!.status = 'running';
  assert.match(run(q).blockers.join(), /暂停/);
  view.tasks[0]!.status = 'completed';
  const old = confirm(q);
  write([{ type: 'object.update', id: ids.bob!, set: { [fieldId]: ['另改'] } }]);
  assert.throws(() => run(old), /过期/);
  assert.equal(workspace.queries.revision(), 3);
});

test('撤销新建条目受关系端点约束，回滚删除恢复原身份和版本，普通创建仍禁止复用', t => {
  const { workspace, ids, write, run, request, confirm, worldId } = setup(t);
  const id = randomUUID(), relation = randomUUID();
  const create: Change = { type: 'object.create', id, worldId, kind: 'entry', fields: { [ids.name!]: ['守门人'] } };
  const original = write([create]);
  write([{ type: 'object.create', id: relation, worldId, kind: 'relation',
    fields: { [ids.source!]: [{ ref: id }], [ids.target!]: [{ ref: ids.port! }] } }]);
  const blocked = run(request({ kind: 'operation', id: original }));
  assert.match(blocked.blockers.join(), /引用/);
  assert(!blocked.token);
  const prior = workspace.read().objects.find(x => x.id === id)!;
  const removal = write([{ type: 'object.delete', id: relation }, { type: 'object.delete', id }]);
  assert.throws(() => write([create]), /历史身份/);
  const q = request({ kind: 'operation', id: removal });
  assert(!run({ ...q, selection: [{ id: relation }] }).token);
  assert(run(confirm(q)).receipt);
  assert(workspace.references().some(r => r.ownerId === relation && r.targetId === id));
  const restored = workspace.read().objects.find(x => x.id === id)!;
  assert.deepEqual(restored.fields['sys.created'], prior.fields['sys.created']);
  assert.deepEqual(restored.fields['sys.version'], [2]);
});

test('会话逆序合并多次变更，指定世界历史修订只生成一条新历史', t => {
  const { workspace, ids, write, run, request, confirm, sessionId } = setup(t);
  const id = ids.alice!, name = ids.name!;
  for (const n of ['初稿', '再改']) write([{ type: 'object.update', id, set: { [name]: [n] } }], randomUUID());
  write([{ type: 'object.update', id, set: { [ids.score!]: [10] } }]);
  const q = request({ kind: 'session', id: sessionId });
  assert.equal(run(confirm(q)).receipt!.revision, 5);
  assert.equal(workspace.history()[0]!.recovery!.operations.length, 2);
  assert.deepEqual(workspace.read().objects.find(x => x.id === id)!.fields[ids.score!], [10]);
  assert.equal(run(confirm(request({ kind: 'version', revision: 2 }))).receipt!.revision, 6);
  const restored = workspace.read().objects.find(x => x.id === id)!;
  assert.deepEqual(restored.fields[name], ['初稿']);
  assert.deepEqual(restored.fields[ids.score!], [3]);
});

test('定义和值原子恢复，非法拆选和提交前故障零修改，回执丢失可重查', t => {
  const { workspace, ids, write, run, request, confirm, fault } = setup(t);
  const id = randomUUID(), target = ids.alice!;
  write([{ type: 'definition.put', definition: { id, name: '时间', marks: [], type: 'number', constraints: {} } },
    { type: 'object.update', id: target, set: { [id]: [6] } }]);
  const op = write([{ type: 'definition.put', definition: { id, name: '时间', marks: [], type: 'text', constraints: {} } },
    { type: 'object.update', id: target, set: { [id]: ['六点'] } }]);
  const q = request({ kind: 'operation', id: op });
  assert(!run({ ...q, selection: [{ id }] }).token);
  const before = workspace.read(), sent = confirm(q);
  fault('beforeHistory');
  assert.throws(() => run(sent), /disconnect/);
  assert.deepEqual(workspace.read(), before);
  fault('afterCommit');
  assert.throws(() => run(sent), /disconnect/);
  assert.equal(run(sent).receipt!.revision, 4);
  assert.equal(workspace.history().length, 4);
  assert.deepEqual(workspace.read().objects.find(x => x.id === target)!.fields[id], [6]);
  assert.equal(workspace.read().definitions.find(d => d.id === id)!.type, 'number');
});

test('文件撤回保留旧版本，删除分块原件后按原身份新增版本', t => {
  const { workspace, ids, write, run, request, confirm, worldId } = setup(t);
  const file = ids.file!, before = workspace.queries.resourceVersion(worldId, file, 1);
  const op = write([{ type: 'resource.put', id: file, worldId, path: 'wiki/港口.md', content: 'YWJj', mime: 'text/plain' }]);
  const q = request({ kind: 'operation', id: op });
  run(confirm(q));
  assert.equal(workspace.queries.resourceVersion(worldId, file, 3).hash, before.hash);
  assert.equal(workspace.queries.resourceVersion(worldId, file, 2).content, 'YWJj');
  const bytes = Buffer.from('雾港'), hash = createHash('sha256').update(bytes).digest('hex'), id = randomUUID();
  workspace.blobs.upload({ worldId, hash, size: bytes.length, offset: 0, content: bytes.toString('base64') });
  const create: Change = { type: 'resource.put', worldId, id, path: '原件.md', content: '', blobHash: hash, mime: 'text/markdown', space: true };
  write([create]);
  const removal = write([{ type: 'resource.delete', id }]);
  assert.throws(() => write([create]), /历史资源身份/);
  run(confirm(request({ kind: 'operation', id: removal })));
  assert.equal(workspace.queries.resourceVersion(worldId, id, 2).hash, hash);
  assert.deepEqual(workspace.blobs.bytes(worldId, hash), bytes);
});

test('兼容值也不可拆开撤销定义转换，共享字段不显示其他世界的值', t => {
  const { workspace, ids, write, run, request, confirm } = setup(t);
  const id = randomUUID(), target = ids.alice!;
  write([{ type: 'definition.put', definition: { id, name: '代号', marks: [], type: 'text', constraints: {} } },
    { type: 'object.update', id: target, set: { [id]: ['甲'] } }]);
  const op = write([{ type: 'definition.put', definition: { id, name: '代号', marks: [], type: 'choice', constraints: { options: ['甲','乙'] } } },
    { type: 'object.update', id: target, set: { [id]: ['乙'] } }]);
  const q = request({ kind: 'operation', id: op });
  for (const selection of [[{ id }], [{ id: target, fieldId: id }]]) {
    const partial = run({ ...q, selection });
    assert(!partial.token);
    assert.match(partial.blockers.join(), /定义和值/);
  }
  assert(run(confirm(q)).receipt);
  const global = write([{ type: 'definition.put', definition: {
    id: ids.name!, scope: 'global', name: '新名称', marks: ['title'], type: 'text', constraints: {},
  } }]);
  const blocked = run(request({ kind: 'operation', id: global }));
  assert.match(blocked.blockers.join(), /其他世界/);
  assert.doesNotMatch(JSON.stringify(blocked), /另一个世界的港口/);
  assert.equal(workspace.queries.revision(), 5);
});

test('正文引用与资源版本配套撤回，受保护的正文所有者阻止单独恢复原件', t => {
  const { workspace, ids, write, run, request, confirm, view, worldId } = setup(t);
  const id = ids.relation!, fieldId = ids.body!, resource = ids.file!;
  const op = write([
    { type: 'resource.put', id: resource, worldId, path: 'wiki/港口.md', content: 'YWJj', mime: 'text/markdown' },
    { type: 'object.update', id, set: { [fieldId]: [{ resource, version: 2 }] } },
  ]);
  const q = request({ kind: 'operation', id: op });
  for (const selection of [[{ id: resource }], [{ id, fieldId }]]) assert(!run({ ...q, selection }).token);
  const accepted = confirm(q);
  view.protections.push({ target: { kind: 'object', id }, enabled: true, key: 'protected', version: 1 });
  const preview = run({ ...q, selection: [{ id: resource }] });
  assert.doesNotMatch(JSON.stringify(preview), /港口.md/);
  assert.throws(() => run(accepted), /重新预览/);
  view.protections.length = 0;
  assert(run(confirm(q)).receipt);
  assert.deepEqual(workspace.read().objects.find(o => o.id === id)!.fields[fieldId], [{ resource, version: 1 }]);
  assert.equal(workspace.queries.resourceVersion(worldId, resource, 3).hash, workspace.queries.resourceVersion(worldId, resource, 1).hash);
});

test('新的原文引用使准备好的预览失效，不公开旁支任务正文', t => {
  const { workspace, ids, write, run, request, confirm, view, worldId, sessionId } = setup(t);
  const id = ids.alice!, fieldId = ids.name!;
  const op = write([{ type: 'object.update', id, set: { [fieldId]: ['顾岚'] } }]);
  const q = request({ kind: 'operation', id: op });
  const submitted = confirm(q);
  view.tasks.push({
    id: randomUUID(), sessionId, title: '不公开的标题', intent: 'read', status: 'completed', createdAt: '', updatedAt: '',
    step: '', version: 2, reads: [], grants: [], needed: [], worldAgent: {
      executor: 'agents-sdk-v1', modelIdentity: 'model',
      request: { worldId, objects: [{ id, version: 2 }], sources: [], prompt: '其他对话', expectedModelRevision: 1 },
      reply: { message: '不应返回的正文', evidence: [] },
    },
  });
  assert.throws(() => run(submitted), /过期/);
  const preview = run(q);
  assert.match(preview.warnings.join(), /引用/);
  assert.doesNotMatch(JSON.stringify(preview), /不公开|不应返回|其他对话/);
  assert.equal(workspace.queries.revision(), 2);
});

test('受保护的历史引用、跨世界目标都不能通过恢复重新关联', t => {
  const { workspace, ids, write, run, request, confirm, view } = setup(t);
  const id = ids.relation!, fieldId = ids.target!;
  const op = write([{ type: 'object.update', id, set: { [fieldId]: [{ ref: ids.alice! }] } }]);
  const q = request({ kind: 'operation', id: op });
  const submitted = confirm(q);
  view.protections.push({ target: { kind: 'object', id: ids.port! }, enabled: true, key: 'port', version: 1 });
  const preview = run(q);
  assert(!preview.token);
  assert(!JSON.stringify(preview).includes(ids.port!));
  assert.throws(() => run(submitted), /重新预览/);
  view.protections.length = 0;
  write([{ type: 'object.update', id, set: { [fieldId]: [{ ref: ids.other! }] } }]);
  const move = write([{ type: 'object.update', id, set: { [fieldId]: [{ ref: ids.alice! }] } }]);
  const foreign = run(request({ kind: 'operation', id: move }));
  assert(!foreign.token);
  assert(!JSON.stringify(foreign).includes(ids.other!));
  assert.equal(workspace.queries.revision(), 4);
});

test('历史字段类型转换为资源后，旧值仍可以预览并整体还原', t => {
  const { workspace, ids, write, run, request, confirm } = setup(t);
  const id = ids.alice!, fieldId = randomUUID();
  write([{ type: 'definition.put', definition: { id: fieldId, name: '原稿', type: 'text', marks: [], constraints: {} } },
    { type: 'object.update', id, set: { [fieldId]: ['初稿'] } }]);
  const op = write([{ type: 'definition.put', definition: { id: fieldId, name: '原稿', type: 'resource', marks: [], constraints: {} } },
    { type: 'object.update', id, set: { [fieldId]: [{ resource: ids.file!, version: 1 }] } }]);
  const q = request({ kind: 'operation', id: op });
  assert.match(run(q).items.find(i => i.id === id)!.after, /初稿/);
  run(confirm(q));
  assert.deepEqual(workspace.read().objects.find(o => o.id === id)!.fields[fieldId], ['初稿']);
});

test('原件缺块和中间历史缺失时不允许生成可提交的恢复', t => {
  const { workspace, db, write, run, request, worldId, ids } = setup(t);
  const bytes = Buffer.from('原始分块'), hash = createHash('sha256').update(bytes).digest('hex'), id = randomUUID();
  workspace.blobs.upload({ worldId, hash, size: bytes.length, offset: 0, content: bytes.toString('base64') });
  write([{ type: 'resource.put', worldId, id, path: '原件.md', content: '', blobHash: hash, mime: 'text/markdown', space: true }]);
  const deletion = write([{ type: 'resource.delete', id }]);
  db.prepare('DELETE FROM space_parts WHERE hash=?').run(hash);
  const preview = run(request({ kind: 'operation', id: deletion }));
  assert.match(preview.blockers.join(), /历史版本不可用/);
  assert(!preview.token);
  const rename = write([{ type: 'object.update', id: ids.alice!, set: { [ids.name!]: ['江临'] } }]);
  db.prepare('DELETE FROM core_history WHERE revision=?').run(2);
  assert.throws(() => run(request({ kind: 'operation', id: rename })), /历史缺失/);
  assert.equal(workspace.queries.revision(), 4);
});
