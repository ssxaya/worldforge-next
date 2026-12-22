import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createApplication } from '../backend/server/http.ts';

for (const count of [1, 3]) test(`任务推送只发布已提交的进度 · ${count} 个订阅者`, { timeout: 15000 }, async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'worldforge-stream-'));
  const app = await createApplication({ dataDir });
  const { server, collaboration, store: { db } } = app;
  const clients = new AbortController();
  t.after(async () => {
    clients.abort();
    await app.close();
    await rm(dataDir, { recursive: true, maxRetries: 5 });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}/api/agent/events`;
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO agent_tasks VALUES (?,?)').run(id, JSON.stringify({ id, status:'running', partialReply:'初稿' }));
  async function connect() {
    const response = await fetch(url, { signal: clients.signal });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    return async () => {
      while (!buffer.includes('\n\n')) {
        const chunk = await reader.read();
        assert(!chunk.done);
        buffer += decoder.decode(chunk.value, { stream:true });
      }
      const end = buffer.indexOf('\n\n') + 2;
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end);
      return frame;
    };
  }
  const readers = await Promise.all(Array.from({ length:count }, connect));
  const receive = () => Promise.all(readers.map(next => next()));
  const initial = await receive();
  for (const frame of initial) assert.match(frame, /初稿/);
  const read = t.mock.method(collaboration, 'read');
  // Reproduce a streaming progress tick without running a model.
  db.transaction(() => {
    db.prepare("UPDATE agent_tasks SET data=json_set(data,'$.partialReply',?) WHERE id=?").run('下一段', id);
    db.exec('UPDATE agent_meta SET eventId=eventId+1 WHERE id=1');
    collaboration.events.emit('change');
  })();
  const frames = await receive();
  for (const frame of frames) {
    assert.equal(frame, frames[0]);
    assert.match(frame, /下一段/);
  }
  console.log({ count, reads: read.mock.callCount(), bytes: Buffer.byteLength(frames[0]!) });
  const reads = read.mock.callCount();
  assert.throws(db.transaction(() => {
    collaboration.action({ type:'session.create', id:crypto.randomUUID(), name:'不可见' });
    throw new Error('rollback');
  }), /rollback/);
  await setImmediate();
  const committed = collaboration.action({ type:'session.create', id:crypto.randomUUID(), name:'已提交' });
  const next = await receive();
  for (const frame of next) {
    assert.doesNotMatch(frame, /不可见/);
    assert.match(frame, /已提交/);
    assert.ok(frame.startsWith('id: ' + committed.eventId + '\n'));
  }
  assert.equal(await (await connect())(), next[0]);
  assert.equal(reads, 1);
});
