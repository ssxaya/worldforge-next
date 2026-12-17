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
