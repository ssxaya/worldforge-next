import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { makeExample } from '../backend/core/example.ts';
import { saveBody } from '../client/wiki.ts';
import { AppError } from '../backend/core/errors.ts';
import { WorkspaceRepository, type CommitStage } from '../backend/server/workspace.ts';
import type { Change, WorkspaceCommand } from '../contracts/workspace.ts';
import type { EditDependencies } from '../backend/server/workspace-reads.ts';
import type { PreparedCommand } from '../backend/server/workspace.ts';
import type { validateState } from '../backend/core/model.ts';

type MustBeFalse<T extends false> = T;
type NoPartialValidation = MustBeFalse<EditDependencies extends Parameters<typeof validateState>[0] ? true : false>;
type NoPartialAuthorization = MustBeFalse<EditDependencies extends PreparedCommand['state'] ? true : false>;

function pair(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 22) });
  const { command, ids } = makeExample(0);
  const queries: string[] = [];
  const db = new Database(':memory:', { verbose: q => queries.push(String(q)) });
  const control = new Database(':memory:');
  t.after(() => { db.close(); control.close(); });
  const local = new WorkspaceRepository(db);
  const full = new WorkspaceRepository(control);
  const worldId = ids.worldA!;
  const input = (changes: Change[]): WorkspaceCommand => ({
    worldId, operationId: randomUUID(), baseRevision: local.queries.revision(), changes,
  });
  const edit = (set: Record<string,unknown[]>, unset?:string[]) =>
    input([{ type:'object.update', id:ids.alice!, set, unset }]);
  function compare(cmd: WorkspaceCommand, error?: string, elapsed = 1000) {
    t.mock.timers.tick(elapsed);
    const result = (run: () => unknown) => {
      try { return run(); }
      catch (e) {
        if (!(e instanceof AppError)) throw e;
        return { error:e.code, status:e.status, message:e.message, details:e.details };
      }
    };
    queries.length = 0;
    const actual = result(()=>local.execute(cmd));
    const sql = [...queries];
    assert.deepEqual(actual,result(()=>full.commit(full.prepare(cmd))));
    if (error) assert.equal((actual as {error:string}).error,error);
    else assert.equal((actual as {operationId:string}).operationId,cmd.operationId);
    assert.deepEqual(local.read(),full.read());
    assert.deepEqual(local.history(),full.history());
    assert.deepEqual(local.references(),full.references());
    for (const table of ['core_directory','core_field_search','core_history_objects','core_version_info','core_resource_owners','core_identities']) {
      const query = `SELECT * FROM ${table} ORDER BY 1,2` + (table === 'core_field_search' ? ',3,4' : '');
      assert.deepEqual(db.prepare(query).all(),control.prepare(query).all());
    }
    return sql;
  }
  compare(command);
  return { ids, local, db, control, edit, input, compare };
}

const fullRead = (sql:string[]) => sql.some(s => /FROM core_objects ORDER BY id/.test(s));

test('dependency planning distinguishes missing objects and relation edits from local reads', t => {
  const { local, edit, input, ids }=pair(t);
  const plan = (cmd:WorkspaceCommand)=>local.queries.editDependencies(cmd);
  assert('editRevision' in plan(edit({[ids.name!]:['标题']})));
  assert.deepEqual(plan(edit({},[ids.source!])),{full:'relation'});
  assert.deepEqual(plan(input([{type:'object.update',id:randomUUID()}])),{full:'object'});
  assert.deepEqual(plan(input([{type:'object.delete',id:ids.bob!}])),{full:'command'});
  t.mock.method(local.queries,'editDependencies',()=>{throw Error('read failure');});
  assert.throws(()=>local.execute(edit({[ids.score!]:[42]})),/read failure/);
  assert.equal(local.queries.revision(),1);
});

test('removal wins over set, including references, without erasing other owners', t => {
  const { ids, local, compare, edit } = pair(t);
  const prior = local.references();
  compare(edit({[ids.body!]:[{resource:ids.file, version:1}]}));
  const cmd = edit({[ids.body!]:[{resource:randomUUID(),version:99}],[ids.name!]:['discard']},[ids.body!,ids.name!]);
  compare(cmd);
  const saved = local.read().objects.find(o=>o.id===ids.alice)!;
  assert(!Object.hasOwn(saved.fields,ids.body!));
  assert(!Object.hasOwn(saved.fields,ids.name!));
  assert.deepEqual(local.references(),prior);
  compare(cmd);
});

test('unchanged unique field, body revisions and recovery candidates retain their dependencies', t => {
  const { ids, local, compare, input, edit } = pair(t);
  const key = randomUUID();
  compare(input([
    {type:'definition.put',definition:{id:key,type:'text',name:'编号',marks:[],constraints:{unique:'world'}}},
    {type:'object.update',id:ids.alice!,set:{[key]:['A'],[ids.body!]:[{resource:ids.file,version:1}]}},
  ]));
  assert(!fullRead(compare(edit({[ids.name!]:['新名称']}))));
  const state=local.read();
  const entry=state.objects.find(o=>o.id===ids.alice)!;
  assert.deepEqual(entry.fields[key],['A']);
  const cmd=saveBody(state,entry,'第二版',ids.body!,ids.file!);
  assert(fullRead(compare(cmd)));
  compare(cmd);
  assert.deepEqual(local.read().resourceVersions.map(v=>v.version).sort(),[1,2]);
  const recovered=local.prepareRecovery(edit({[ids.body!]:[{resource:ids.file,version:1}]}),{
    requestHash:'test',scope:{kind:'version',revision:state.revision},operations:[cmd.operationId],
  });
  assert('state' in recovered && recovered.state.objects.some(o=>o.id===ids.other));
  assert.equal(recovered.state.resourceVersions.length,2);
});

test('unchanged world keys still detect historical duplicates without trusting search rows', t => {
  const { ids, edit, input, compare, db, control } = pair(t);
  const key = randomUUID();
  compare(input([
    {type:'definition.put',definition:{id:key,scope:'global',type:'json',name:'编号',marks:[],constraints:{unique:'world'}}},
    {type:'object.update',id:ids.alice!,set:{[key]:[{a:1,b:null}]}},
    {type:'object.update',id:ids.other!,set:{[key]:[{a:1,b:null}]}},
  ]));
  assert(!fullRead(compare(edit({[ids.name!]:['世界内有效']}))));
  for (const connection of [db,control]) {
    connection.prepare("UPDATE core_objects SET data=json_set(data,?,json(?)) WHERE id=?")
      .run('$.fields.' + key, JSON.stringify([{b:null,a:1}]), ids.bob!);
  }
  const sql = compare(edit({[ids.name!]:['不能掩盖冲突']}),'MODEL_INVALID');
  assert(!fullRead(sql));
  assert(sql.some(s=>s.includes('FROM core_objects WHERE worldId=')));
  assert(fullRead(compare(edit({[key]:[{a:2}]}))));
  assert(fullRead(compare(edit({},[key]))));
});

test('body and version pointer roll back together, preserve old links and reject duplicate paths', t => {
  const { ids, local, db, input, compare } = pair(t);
  const state = local.read();
  const file = state.resources.find(row => row.id === ids.file)!;
  const put = { type:'resource.put' as const, id:file.id, worldId:file.worldId, path:file.path, mime:'text/markdown', content:btoa('next') };
  const update = { type:'object.update' as const, id:ids.alice!, set:{[ids.body!]:[{resource:file.id,version:2}]} };
  assert(fullRead(compare(input([{...put,id:randomUUID()}]),'MODEL_INVALID')));
  compare(input([update]),'MODEL_INVALID');
  const cmd = input([update,put]);
  const before = db.serialize();
  const interrupted = new WorkspaceRepository(db,()=>{},stage=>{ if (stage==='beforeHistory') throw Error('injected'); });
  assert.throws(()=>interrupted.execute(cmd),/injected/);
  assert.deepEqual(db.serialize(),before);
  assert(fullRead(compare(cmd)));
  const detail = local.queries.entry(file.worldId,ids.relation!);
  assert.deepEqual(detail.object.fields[ids.body!],[{ resource:file.id, version:1 }]);
  assert.deepEqual(detail.versions.map(v=>v.version),[1,2]);
  assert.equal(local.queries.resourceVersion(file.worldId,file.id,1).content,state.resourceVersions[0]!.content);
});

test('prepared command cannot overwrite a newer direct edit', t => {
  const { ids, local, compare, edit }=pair(t);
  const pending=local.prepare(edit({[ids.name!]:['旧']}));
  compare(edit({[ids.name!]:['新']}));
  assert.throws(()=>local.commit(pending),{code:'VERSION_CONFLICT'});
  assert.equal(local.queries.directory(ids.worldA!).entries.find(e=>e.id===ids.alice)?.title,'新');
});

test('direct edit reads one object, while public preparation still supplies all worlds and objects', t => {
  const { local, ids, compare, edit } = pair(t);
  const cmd = edit({ [ids.score!]:[0], [ids.name!]:['改名'] });
  const prepared = local.prepare(cmd,{actor:'agent',taskId:randomUUID()});
  assert('state' in prepared && prepared.state.objects.some(o=>o.id===ids.other));
  const sql = compare(cmd);
  assert.equal(sql.filter(s=>/FROM core_objects/.test(s)).length,1);
  assert(sql.some(s=>s.includes('FROM core_objects WHERE id=')));
  assert(!sql.some(s=>/FROM core_(resources|version_info|resource_versions)|FROM core_definitions ORDER/.test(s)));
  compare(cmd);
  compare({...cmd, operationId:randomUUID()},'VERSION_CONFLICT');
  compare({...cmd,changes:edit({[ids.score!]:[20]}).changes},'OPERATION_CONFLICT');
  compare(edit({[ids.score!]:['0']}),'MODEL_INVALID');
  compare(edit({[ids.score!]:[]}));
  compare(edit({},[ids.score!]));
  compare(edit({'sys.id':[randomUUID()]}),'MODEL_INVALID');
  compare(edit({[randomUUID()]:[1]}),'MODEL_INVALID');
});

test('reference targets, versions, duplicate positions, missing and empty values match full preparation', t => {
  const { ids, compare, edit, input } = pair(t);
  const link = randomUUID(), restricted = randomUUID(), json = randomUUID();
  compare(input([
    {type:'definition.put',definition:{id:link,name:'关联',type:'reference',marks:[],constraints:{}}},
    {type:'definition.put',definition:{id:restricted,name:'同世界',type:'reference',marks:[],constraints:{sameWorld:true,targetKinds:['entry']}}},
    {type:'definition.put',definition:{id:json,name:'配置',type:'json',marks:[],constraints:{}}},
  ]));
  const sql = compare(edit({
    [link]:[ids.bob,ids.other,ids.alice,ids.bob].map(ref=>({ref})),
    [json]:[null,false,0,'', {a:[1,2]}],
    [ids.body!]:[{resource:ids.file,version:1}],
  }));
  assert(!fullRead(sql));
  assert(sql.some(s=>s.includes('core_version_info')));
  assert(!sql.some(s=>s.includes('core_resource_versions')));
  assert(!fullRead(compare(edit({[ids.name!]:['保留原引用']}))));
  compare(edit({[link]:[{ref:randomUUID()}]}),'MODEL_INVALID');
  compare(edit({[restricted]:[{ref:ids.other}]}),'MODEL_INVALID');
  compare(edit({[restricted]:[{ref:ids.worldA}]}),'MODEL_INVALID');
  compare(edit({[ids.body!]:[{resource:ids.file,version:2}]}),'MODEL_INVALID');
  compare(edit({[ids.body!]:[null]}),'MODEL_INVALID');
  compare(edit({[json]:[]},[link,ids.body!]));
  compare(edit({},[json]));
});

test('same-world batches share dependencies, preserve ordering and roll back together', t => {
  const { ids, input, compare, db } = pair(t);
  const link = randomUUID(), key = randomUUID();
  compare(input([
    {type:'definition.put',definition:{id:link,type:'reference',name:'朋友',marks:[],constraints:{}}},
    {type:'definition.put',definition:{id:key,type:'text',name:'编号',marks:[],constraints:{unique:'world'}}},
    {type:'object.update',id:ids.alice!,set:{[key]:['A']}},
    {type:'object.update',id:ids.bob!,set:{[key]:['B']}},
  ]));
  const changes = [
    {type:'object.update' as const,id:ids.alice!,set:{[key]:['A'],[link]:[{ref:ids.bob},{ref:ids.other}]}},
    {type:'object.update' as const,id:ids.bob!,set:{[link]:[{ref:ids.alice}],[ids.body!]:[{resource:ids.file,version:1}]}},
  ].sort((a,b)=>a.id < b.id ? 1 : -1);
  const cmd = input(changes);
  const before = db.serialize();
  const interrupted = new WorkspaceRepository(db,()=>{},stage=>{ if (stage==='beforeHistory') throw Error('injected'); });
  assert.throws(()=>interrupted.execute(cmd),/injected/);
  assert.deepEqual(db.serialize(),before);
  assert(!fullRead(compare(cmd)));
  compare(cmd);
  const update = (id:string, set:Record<string,unknown[]>) => ({type:'object.update' as const,id,set});
  const a = update(ids.alice!,{[ids.name!]:['新姓名']});
  assert(!fullRead(compare(input([a,update(ids.bob!,{[link]:[{ref:randomUUID()}]})]),'MODEL_INVALID')));
  assert(fullRead(compare(input([a,a]),'MODEL_INVALID')));
  assert(fullRead(compare(input([a,update(ids.other!,{[ids.name!]:['另一世界']})]))));
  assert(fullRead(compare(input([a,update(ids.bob!,{[ids.source!]:[]})]))));
  assert(fullRead(compare(input([update(ids.alice!,{[key]:['B']}),update(ids.bob!,{[key]:['A']})]))));
});

test('global uniqueness, relation changes and multi-edit swaps take the full path', t => {
  const { ids, compare, edit, input } = pair(t);
  const key = randomUUID();
  compare(input([
    {type:'definition.put',definition:{id:key,scope:'global',name:'编号',type:'number',marks:[],constraints:{unique:'workspace'}}},
    {type:'object.update',id:ids.other!,set:{[key]:[24]}},
    {type:'object.update',id:ids.bob!,set:{[key]:[23]}},
  ]));
  assert(fullRead(compare(edit({[key]:[24]}),'MODEL_INVALID')));
  assert(fullRead(compare(edit({[key]:[22]}))));
  assert(fullRead(compare(input([
    {type:'object.update',id:ids.alice!,set:{[key]:[23]}},
    {type:'object.update',id:ids.bob!,set:{[key]:[22]}},
  ]))));
  compare(edit({},[key]));
  assert(fullRead(compare(edit({},[ids.source!]))));
  assert(fullRead(compare(input([{type:'object.update',id:ids.relation!,unset:[ids.target!]}]),'MODEL_INVALID')));
  compare(input([{type:'world.set-deleted',id:ids.worldA!,deleted:true}]));
  compare({...edit({[ids.score!]:[9]}),worldId:ids.worldB},'WORLD_DELETED');
  compare({...input([{type:'object.update',id:ids.other!,set:{[ids.local!]:['非法']}}]),worldId:ids.worldB},'MODEL_INVALID');
  compare(input([{type:'world.set-deleted',id:ids.worldA!,deleted:false}]));
  compare(edit({[ids.score!]:[9]}));
});

test('failed direct writes roll back indexes, and lost responses reuse the committed receipt', t => {
  const { db, ids, local, edit, compare } = pair(t);
  const cmd = edit({[ids.name!]:['重试']});
  const before = db.serialize();
  let fault: CommitStage;
  const interrupted = new WorkspaceRepository(db,()=>{},stage=>{if (stage===fault) throw Error('injected');});
  for (fault of ['afterRows','beforeHistory'] as const) {
    assert.throws(()=>interrupted.execute(cmd),/injected/);
    assert.deepEqual(db.serialize(),before);
  }
  fault='afterCommit';
  assert.throws(()=>interrupted.execute(cmd),/injected/);
  compare(cmd, undefined, 0);
  assert.equal(local.history().filter(h=>h.operationId===cmd.operationId).length,1);
});
