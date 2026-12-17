import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { setTimeout as wait } from 'node:timers/promises';
import { WorkspaceRepository } from '../backend/server/workspace.ts';
import { Collaboration } from '../backend/server/collaboration.ts';
import { activity } from '../backend/server/activity.ts';
import { command, newWorld } from '../client/wiki.ts';
import type { AgentTaskStatus } from '../contracts/collaboration.ts';

export const uuid = () => crypto.randomUUID();
export async function until(service: Collaboration, id: string, status: AgentTaskStatus) {
  for (let i=0; i<100 && service.task(id).status !== status; i++) await wait(5);
  assert.equal(service.task(id).status, status, service.task(id).error);
  return service.task(id);
}
export function setup() {
  const db = new Database(':memory:'), repo = new WorkspaceRepository(db);
  const service = new Collaboration(db, repo);
  const create = (name: string) => {
    const w = newWorld(repo.read(), name, '');
    repo.execute(w.command);
    return w.worldId;
  };
  const worldId = create('雾港'), other = create('山谷');
  const sessionId = uuid(), id = uuid();
  service.action({ type: 'session.create', id: sessionId, name: '甲' });
  const field = repo.read().definitions.find(d => d.marks.includes('title') && d.scope === worldId)!.id;
  const plan = { type: 'task.enqueue', id, sessionId, intent: 'change', title: '改名',
    reads: [{ kind:'object', id: worldId }], command: command(repo.read(),worldId,[
      { type:'object.update',id:worldId,set:{[field]:['雾港新城']} }]) };
  const control = (type: string) => service.action({ type, id, expectedVersion:service.task(id).version });
  return { db, repo, service, worldId, other, sessionId, id, field, plan, control };
}

test('operation origin is server-owned and filtered by actual world, session, task and protection', async () => {
  const {db,repo,service,worldId,other,sessionId,id,field,plan,control} = setup();
  try {
    assert.throws(() => service.action({...plan, sources:[]}));
    service.action(plan);
    await until(service,id,'waiting');
    control('task.approve');
    await until(service,id,'completed');
    const query = (taskId:string, world=worldId) => activity(repo,service.read(),{worldId:world,taskId,sessionId});
    const record = query(id).records[0]!;
    assert.equal(record.worldId, worldId);
    assert.equal(record.sources?.[0]?.usage, 'read');
    assert.equal(record.sources?.[0]?.version, 1);
    assert.equal(record.operationId, plan.command.operationId);
    assert.throws(()=>query(uuid()));
    assert.throws(()=>query(id,other));
    service.action({type:'protection.set',target:{kind:'field',objectId:worldId,id:field},enabled:true,expectedVersion:0});
    assert.throws(()=>query(id));
    assert.equal(repo.history().length,3);
  } finally { await service.stop(); db.close(); }
});

test('another session can change the same entry without overwriting unrelated fields', async () => {
  const {db,repo,service,worldId,id,field,plan,control} = setup();
  try {
    service.action(plan);
    await until(service,id,'waiting');
    const other = uuid();
    repo.execute(command(repo.read(),worldId,[
      {type:'definition.put',definition:{id:other,name:'历史',scope:worldId,type:'text',marks:[],constraints:{}}},
      {type:'object.update',id:worldId,set:{[other]:['建城']}}]));
    control('task.approve');
    await until(service,id,'completed');
    const result=repo.read().objects.find(o=>o.id===worldId)!;
    assert.deepEqual(result.fields[field],['雾港新城']);
    assert.deepEqual(result.fields[other],['建城']);
    assert.match(repo.history()[0]!.resolution![0]!,/无关/);
    service.action(plan);
    assert.equal(repo.history().filter(h=>h.taskId===id).length,1);
  } finally {await service.stop();db.close();}
});

test('three-way decisions reject stale and forged input, recheck grants and preserve the original plan', async () => {
  for(const choice of ['current','manual','proposed']) {
    const {db,repo,service,worldId,id,field,plan,control} = setup();
    try {
      service.action(plan);
      await until(service,id,'waiting');
      const change=(name:string)=>repo.execute(command(repo.read(),worldId,[{type:'object.update',id:worldId,set:{[field]:[name]}}]));
      change('手改');
      control('task.approve');
      const t=await until(service,id,'conflict');
      const view=()=>service.read().tasks.find(row=>row.id===id)!.comparison!;
      const first=view();
      assert.deepEqual(first.fields[0]!.before,['雾港']);
      const resolve={type:'task.resolve', id, expectedVersion:t.version, revision:first.revision,
        decisions:[{key:first.fields[0]!.key,choice,value:['合并']}]};
      assert.throws(()=>service.action({...resolve,decisions:[{key:'fake',choice}]}));
      change('再改');
      assert.throws(()=>service.action(resolve));
      assert.deepEqual(view().fields[0]!.current,['再改']);
      service.action({...resolve,revision:view().revision});
      if(choice!=='current'){
        await until(service,id,'waiting');
        control('task.approve');
      }
      await until(service,id,'completed');
      assert.equal(repo.history().filter(h=>h.taskId===id).length,choice==='current'?0:1);
      assert.deepEqual(repo.read().objects.find(o=>o.id===worldId)!.fields[field],
        [choice==='current'?'再改':choice==='manual'?'合并':'雾港新城']);
      assert.equal(service.task(id).originalCommand?.operationId,plan.command.operationId);
    } finally {await service.stop();db.close();}
  }
});
