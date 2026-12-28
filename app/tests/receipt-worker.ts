import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../backend/server/store.ts';
import { WorkspaceRepository } from '../backend/server/workspace.ts';
import { Collaboration } from '../backend/server/collaboration.ts';

const [, , dir, id, operationId] = process.argv;
assert(dir && id && operationId);
const store = new Store(dir);
let writes = 0;
const repo = new WorkspaceRepository(store.db,undefined,()=>{writes++;});
const service = new Collaboration(store.db,repo);
try {
  await delay(30);
  const task = service.task(id);
  assert.equal(task.status,'interrupted');
  const resume = {type:'task.resume',id,expectedVersion:task.version};
  service.action(resume);
  assert.throws(()=>service.action(resume),/任务状态已改变/);
  for(let n=0;n<100 && service.task(id).status!=='completed';n++) await delay(10);
  assert.equal(service.task(id).status,'completed');
  assert.equal(service.task(id).receipt?.operationId,operationId);
  assert.equal(repo.history().filter(h=>h.taskId===id).length,1);
  assert.equal(writes,0);
} finally {
  await service.stop();
  store.close();
}
