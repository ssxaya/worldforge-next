import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createApplication } from '../backend/server/http.ts';
import {CreationModel} from '../backend/server/creation-model.ts';
import {newWorld} from '../client/wiki.ts';
import type {CollaborationView} from '../contracts/collaboration.ts';

for(const delivery of ['read','delegate'] as const) test('延迟的无效工具调用不能伪造回执 '+delivery,{timeout:15000},async t=>{
  const dataDir=await mkdtemp(path.join(tmpdir(),'worldforge-draft-'));
  const model=new CreationModel(undefined,{baseUrl:'http://127.0.0.1:1234',apiKey:'',model:'fixture'},async()=>{
    const encode=(delta:object,finish_reason:string|null)=>new TextEncoder().encode('data: '+JSON.stringify({choices:[{delta,finish_reason}]})+'\n\n');
    return new Response(new ReadableStream({async start(controller){
      controller.enqueue(encode({content:'FAKE_WRITE_DONE'},null));
      await new Promise(resolve=>setTimeout(resolve,450));
      controller.enqueue(encode({tool_calls:[{id:'bad',function:{name:'unavailable_write',arguments:'{}'}}]},'tool_calls'));
      controller.close();
    }}),{headers:{'content-type':'text/event-stream'}});
  });
  const app=await createApplication({dataDir,model});
  const {workspace,server,collaboration}=app;
  const abort=new AbortController();
  t.after(async()=>{abort.abort();await app.close();await rm(dataDir,{recursive:true,maxRetries:5});});
  const world=newWorld(workspace.read(),'雾港','');
  const revision=workspace.execute(world.command).revision;
  const sessionId=crypto.randomUUID(),id=crypto.randomUUID();
  collaboration.action({type:'session.create',id:sessionId,name:'流式测试'});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();
  assert(address && typeof address==='object');
  const stream=await fetch('http://127.0.0.1:'+address.port+'/api/agent/events',{signal:abort.signal});
  collaboration.action({type:'task.world-agent',sessionId,id,request:{worldId:world.worldId,prompt:'查一下资料',objects:[],sources:[],delivery,expectedModelRevision:0}});
  const reader=stream.body!.getReader(), decoder=new TextDecoder();
  let buffer='',sawDraft=false;
  for(;;){
    const packet=await reader.read();
    assert(!packet.done);
    buffer+=decoder.decode(packet.value,{stream:true});
    const frames=buffer.split('\n\n');
    buffer=frames.pop()!;
    for(const frame of frames){
      const data=frame.split('\n').find(line=>line.startsWith('data: '));
      if(!data)continue;
      const task=(JSON.parse(data.slice(6)) as CollaborationView).tasks.find(row=>row.id===id);
      if(!task)continue;
      assert(!task.receipt);
      if(task.partialReply){assert.equal(task.status,'running');sawDraft=true;}
      if(task.status==='failed'){
        assert.equal(sawDraft,delivery==='read');
        assert.equal(task.partialReply,undefined);
        assert.equal(workspace.read().revision,revision);
        return;
      }
    }
  }
});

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
