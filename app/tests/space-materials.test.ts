import { compileSpace } from '../backend/server/agent-space.ts';
import type { SpaceInput } from '../contracts/world-agent.ts';
import { recover } from '../backend/server/recovery.ts';
import { initialPolicy } from '../backend/core/authorization.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import JSZip from 'jszip';
import { WorkspaceRepository } from '../backend/server/workspace.ts';
import { command, moveResources, newWorld } from '../client/wiki.ts';
import { partSize, partRequest } from '../contracts/space-materials.ts';
import { SpaceReading } from '../backend/server/space-reading.ts';
import { nativeModel } from '../backend/server/native-model.ts';

function workspace() {
  const db = new Database(':memory:');
  const repo = new WorkspaceRepository(db);
  const world = newWorld(repo.read(),'资料测试','');
  repo.execute(world.command);
  const { worldId } = world;
  function stage(bytes: Buffer, path: string, id: string = randomUUID()) {
    const hash = createHash('sha256').update(bytes).digest('hex');
    const query = { worldId, hash, size: bytes.length };
    for (let offset=0;offset<bytes.length;offset+=partSize) {
      const part = { ...query, offset, content:bytes.subarray(offset,offset+partSize).toString('base64') };
      const next = repo.blobs.upload(part);
      assert.equal(next.offset,Math.min(offset+partSize,bytes.length));
      assert.deepEqual(repo.blobs.upload(part),next);
      assert.deepEqual(repo.blobs.upload({ ...query,offset:0 }),next);
    }
    return { id, type:'resource.put' as const, worldId, mime:'application/octet-stream', path, space:true, blobHash:hash, content:'' };
  }
  return { db,repo,worldId,stage };
}

test('不存在和已删除世界不能上传或试探进度，恢复后可重试',t=>{
  const {db,repo,worldId}=workspace();
  t.after(()=>db.close());
  const part={worldId,hash:createHash('sha256').update('a').digest('hex'),size:1,offset:0,content:'YQ=='};
  repo.execute(command(repo.read(),worldId,[{type:'world.set-deleted',id:worldId,deleted:true}]));
  for(const content of [undefined,'YQ==']){
    assert.throws(()=>repo.blobs.upload({...part,content,worldId:randomUUID()}),{status:404});
    assert.throws(()=>repo.blobs.upload({...part,content}),{status:409,code:'WORLD_DELETED'});
  }
  for(const table of ['space_blobs','space_parts']) assert.equal(db.prepare('SELECT count(*) FROM '+table).pluck().get(),0);
  repo.execute(command(repo.read(),worldId,[{type:'world.set-deleted',id:worldId,deleted:false}]));
  assert.equal(repo.blobs.upload(part).offset,1);
  assert.equal(repo.blobs.upload(part).offset,1);
});

for(const chunked of [false,true]) test('历史文本按原版本路径解析，现行查阅不放开已删除原件 '+chunked,async t=>{
  const {db,repo,worldId,stage}=workspace();
  t.after(()=>db.close());
  const bytes=Buffer.from('雾港名册');
  const item=chunked ? stage(bytes,'资料/名册.md') : {type:'resource.put' as const,id:randomUUID(),worldId,
    path:'资料/名册.md',mime:'application/octet-stream',space:true,content:bytes.toString('base64')};
  repo.execute(command(repo.read(),worldId,[item]));
  repo.execute(command(repo.read(),worldId,[{type:'resource.put',id:item.id,worldId,path:'资料/新版.pdf',
    mime:'application/pdf',content:'YQ==',space:true}]));
  const ref={worldId,resourceId:item.id,version:1,format:'text' as const,offset:0};
  assert.equal((await repo.index.page(ref)).content,'雾港名册');
  repo.execute(command(repo.read(),worldId,[{type:'resource.delete',id:item.id}]));
  const fresh=new WorkspaceRepository(db);
  assert.equal((await fresh.index.page(ref)).content,'雾港名册');
  await assert.rejects(fresh.index.ensure(ref),{status:404});
  await assert.rejects(fresh.index.page({...ref,worldId:randomUUID()}),{status:404});
  await assert.rejects(fresh.index.page({...ref,version:3}),{status:404});
});

test('chunk compatibility marker is atomic and never downgrades a future database',()=>{
  const {db,repo,worldId,stage}=workspace();
  try {
    const change=stage(Buffer.from('new content'),'资料/版本.md');
    const put=command(repo.read(),worldId,[change]);
    const version=()=>db.pragma('user_version',{simple:true});
    assert.equal(version(),4);
    const interrupted=new WorkspaceRepository(db,undefined,phase=>{if(phase==='beforeHistory')throw Error('interrupt');});
    assert.throws(()=>interrupted.execute(put),/interrupt/);
    assert.equal(version(),4);
    assert.equal(db.prepare('SELECT attached FROM space_blobs').pluck().get(),0);
    repo.execute(put);
    assert.equal(version(),5);
    const later=command(repo.read(),worldId,[stage(Buffer.from('another'),'资料/接续.md')]);
    db.pragma('user_version = 6');
    assert.throws(()=>repo.execute(later),/版本较新/);
    assert.throws(()=>new WorkspaceRepository(db),/版本较新/);
    assert.equal(version(),6);
  } finally {db.close();}
});
test('chunked originals survive retries, revisions and copies without being serialized into snapshots',async () => {
  const { db,repo,worldId,stage } = workspace();
  try {
    const bytes = Buffer.from('星钟室'.repeat(140000)+'远方的港口');
    const change = stage(bytes,'资料/目录/原文.md');
    const query = { worldId,resourceId:change.id,version:1 };
    const put = command(repo.read(),worldId,[change]);
    assert.throws(() => repo.prepare(put,{actor:'agent',taskId:randomUUID()}));
    assert.throws(() => repo.execute({...put,worldId:randomUUID()}));
    assert.throws(() => repo.execute({...put,changes:[{...change,space:false}]}));
    assert.throws(() => repo.blobs.upload({worldId,hash:'0'.repeat(64),size:1,offset:0,content:'YQ=='}),/校验/);
    assert(!partRequest.safeParse({worldId,hash:change.blobHash,size:100000001,offset:0}).success);
    repo.execute(put);
    assert.equal(db.pragma('user_version',{simple:true}),5);
    const fresh = new WorkspaceRepository(db);
    assert.equal(fresh.queries.resourceVersion(worldId,change.id,1).chunked,bytes.length);
    assert(JSON.stringify(fresh.read()).length < 20000);
    fresh.execute(moveResources(fresh.read(),worldId,change.path,'资料/副本.md',true,true));
    fresh.execute(command(fresh.read(),worldId,[stage(Buffer.from('第二版'),change.path,change.id)]));
    const parts = [];
    for (let offset=0;offset<bytes.length;offset+=partSize) {
      const page = await fresh.index.page({...query,format:'original',offset});
      parts.push(Buffer.from(page.content,'base64'));
    }
    assert(Buffer.concat(parts).equals(bytes));
    await assert.rejects(fresh.index.page({...query,worldId:randomUUID(),format:'original',offset:0}));
    const old = await fresh.index.ensure(query);
    assert.equal(fresh.index.read(old,old.size-5,old.size),'远方的港口');
    assert.equal([...fresh.index.matches(worldId,'港口')].length,1);
    const current = await fresh.index.ensure({...query,version:2});
    assert.equal(fresh.index.read(current,0,3),'第二版');
  } finally { db.close(); }
});

test('PDF and DOCX workers extract text, reject malformed documents and keep the originals',async () => {
  const { db,repo,worldId,stage } = workspace();
  try {
    const docx = new JSZip();
    docx.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>潮港</w:t></w:r></w:p></w:body></w:document>');
    const pdf = ['%PDF-1.4','1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj','2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj',
      '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
      '5 0 obj << /Length 36 >> stream','BT /F1 12 Tf 10 50 Td (Harbor) Tj ET','endstream','endobj','trailer << /Root 1 0 R /Size 6 >>','%%EOF'].join('\n');
    const changes = [stage(await docx.generateAsync({type:'nodebuffer'}),'传记.docx'),stage(Buffer.from(pdf),'港口.pdf'),stage(Buffer.from('oops'),'损坏.pdf')];
    repo.execute(command(repo.read(),worldId,changes));
    const read = (i:number) => repo.index.page({worldId,resourceId:changes[i]!.id,version:1,offset:0,format:'text'});
    assert.match((await read(0)).content,/潮港/);
    assert.match((await read(1)).content,/Harbor/);
    await assert.rejects(read(2),/无法解析/);
  } finally { db.close(); }
});

test('selected ranges stay bounded, even for partial headings, citations, world deletion and nearby context',async () => {
  const { db,repo,worldId,stage } = workspace();
  try {
    const file = stage(Buffer.from('# 私有章节\n获准片段以及秘密'),'章节.md');
    repo.execute(command(repo.read(),worldId,[file]));
    const request = {worldId,quotes:[{worldId,resourceId:file.id,version:1,start:7,end:11}],mode:'suggest' as const,
      prompt:'整理',modelIdentity:'test',expectedModelRevision:0};
    const reading = new SpaceReading(db,repo,randomUUID(),request,new AbortController().signal,()=>{},()=>{});
    await reading.prepare(nativeModel({async *stream(){ throw new Error(); }}));
    assert.doesNotMatch(JSON.stringify(reading.overview({})),/私有|秘密/);
    assert.equal(reading.locate(0,'获准片段'),7);
    assert.throws(()=>reading.locate(0,'私有'));
    let allowed = true;
    const guarded = new SpaceReading(db,repo,randomUUID(),request,new AbortController().signal,
      () => { if (!allowed) throw new Error('撤权'); },()=>{});
    await guarded.prepareIndex();
    const shared = guarded.tools().find(t => t.name === 'read_version')!;
    const { RunContext } = await import('@openai/agents-core');
    const read = () => shared.invoke(new RunContext(), JSON.stringify({resourceId:file.id, version:1, start:7, length:40}));
    assert.match(String(await read()), /获准片段/);
    allowed = false;
    await assert.rejects(read, /撤权/);
    allowed = true;
    repo.execute(command(repo.read(),worldId,[stage(Buffer.from('新内容'),'章节.md',file.id)]));
    await assert.rejects(read, /版本已改变/);
    repo.execute(command(repo.read(),worldId,[{type:'world.set-deleted',id:worldId,deleted:true}]));
    assert.throws(reading.charge);
  } finally { db.close(); }
});

if (process.env.WORLDFORGE_SCALE_TEST === '1') test('100 MB original, ten million Chinese characters, 10000 files and a 5 GB quota boundary',async () => {
  const { db,repo,worldId,stage } = workspace();
  try {
    const files = [];
    const large = Buffer.alloc(100000000,32);
    large.write('潮港星钟室'.repeat(2000000),0);
    large.write('极昼雪山',large.length-12);
    const main = stage(large,'资料/长篇.txt');
    files.push(main);
    for (let i=1;i<10000;i++) files.push(stage(Buffer.from('不同卷'+i),'资料/第'+i+'卷.txt'));
    repo.execute(command(repo.read(false),worldId,files));
    assert.equal(repo.queries.files(worldId).files.length,10000);
    const indexed = await repo.index.ensure({worldId,resourceId:main.id,version:1});
    assert.equal(repo.index.read(indexed,indexed.size-4,indexed.size),'极昼雪山');
    assert.equal([...repo.index.matches(worldId,'极昼雪山')].length,1);
    assert(repo.blobs.bytes(worldId,main.blobHash).equals(large));
    const total = Number(db.prepare('SELECT sum(size) FROM space_blobs').pluck().get());
    db.prepare('INSERT INTO space_blobs VALUES (?,?,?,0,0,?)').run(worldId,'reserved',5000000000-total,Date.now());
    assert.throws(()=>stage(Buffer.from('再增加一份'),'超额.txt'),/5 GB/);
    assert.equal(db.pragma('quick_check',{simple:true}),'ok');
  } finally { db.close(); }
});

test('semantic search binds the displayed service, skips selected ranges and reuses cached local vectors',async () => {
  const {createServer} = await import('node:http');
  const {SpaceVector,vectorService} = await import('../backend/server/space-vector.ts');
  const {db,repo,worldId,stage} = workspace();
  const received:string[][] = [];
  const server = createServer(async (req,res) => {
    const parts:Buffer[] = [];
    for await (const part of req) parts.push(part);
    const {input} = JSON.parse(Buffer.concat(parts).toString()) as {input:string[]};
    received.push(input);
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({data:input.map((_,index) => ({index,embedding:[1,0]}))}));
  });
  const old = {...process.env};
  try {
    await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
    const address = server.address();
    assert(address && typeof address !== 'string');
    process.env.WORLDFORGE_EMBEDDING_URL = 'http://127.0.0.1:'+address.port+'/v1';
    process.env.WORLDFORGE_EMBEDDING_MODEL = 'fixture';
    process.env.WORLDFORGE_EMBEDDING_KEY = 'local-test';
    const changes = [stage(Buffer.from('港湾'),'海岸.md'),stage(Buffer.from('私密资料'),'敏感.md')];
    repo.execute(command(repo.read(),worldId,changes));
    const files = await Promise.all(changes.map(async (c,sourceIndex) => {
      const file = await repo.index.ensure({worldId,resourceId:c.id,version:1});
      return {...file,sourceIndex,version:1,start:sourceIndex,end:file.size};
    }));
    const signal = new AbortController().signal;
    let charges = 0;
    assert.throws(()=>new SpaceVector(db,'stale',signal,()=>{}),/重新确认/);
    const vectors = new SpaceVector(db,vectorService()!.label,signal,()=>{charges++;});
    await vectors.build(repo.index,files);
    await vectors.build(repo.index,files);
    const hits = await vectors.nearest(files,'水域');
    assert.equal(hits[0]!.section.body,'港湾');
    assert.equal(charges,2);
    assert.deepEqual(received,[['港湾'],['水域']]);
  } finally {
    for (const name of ['WORLDFORGE_EMBEDDING_URL','WORLDFORGE_EMBEDDING_MODEL','WORLDFORGE_EMBEDDING_KEY']) {
      if (old[name] === undefined) delete process.env[name]; else process.env[name] = old[name];
    }
    server.close();
    db.close();
  }
});

test('删除分块原件后仅从确认过的历史恢复相同身份和字节',t=>{
  const {db,repo,worldId,stage}=workspace();t.after(()=>db.close());
  const bytes=Buffer.from('旧日志'.repeat(140000)),file=stage(bytes,'旧稿/日志.md');
  repo.execute(command(repo.read(),worldId,[file]));
  const removal=command(repo.read(),worldId,[{type:'resource.delete',id:file.id}]);
  repo.execute(removal);
  assert.ok(!repo.read().resources.some(r=>r.id===file.id));
  assert.equal(repo.queries.resourceVersion(worldId,file.id,1).hash,file.blobHash);
  assert.throws(()=>repo.queries.resourceVersion(randomUUID(),file.id,1));
  const view={eventId:0,defaults:initialPolicy(),sessions:[],tasks:[],protections:[]};
  const request={worldId,operationId:randomUUID(),scope:{kind:'operation' as const,id:removal.operationId}};
  const preview=recover(repo,view,request);
  assert.ok(preview.token,JSON.stringify(preview.blockers));
  assert.ok(recover(repo,view,{...request,confirm:preview.token}).receipt);
  assert.equal(repo.queries.resourceVersion(worldId,file.id,2).hash,file.blobHash);
  assert.ok(repo.blobs.bytes(worldId,file.blobHash).equals(bytes));
});

test('分块原件复制只复用本世界已读版本，更新保留老版本，保护和路径冲突阻断',t=>{
  const {db,repo,worldId,stage}=workspace();t.after(()=>db.close());
  const file=stage(Buffer.from('旧稿'.repeat(180000)),'旧稿/原文.md');
  repo.execute(command(repo.read(),worldId,[file]));
  const input:SpaceInput={action:'space',op:'copy',targetId:file.id,version:1,path:'存档/原文.md',text:null};
  const plan=(part:Partial<SpaceInput>={},allow=true)=>compileSpace(repo,repo.read(false),worldId,{...input,...part},()=>allow,randomUUID());
  assert.throws(()=>plan({},false));
  assert.throws(()=>plan({path:file.path}));
  const copy=plan();
  assert.throws(()=>repo.prepare(copy.command,{actor:'agent',taskId:randomUUID()}));
  repo.execute(copy.command);
  assert.equal(repo.queries.resourceVersion(worldId,copy.entryId,1).hash,file.blobHash);
  repo.execute(plan({op:'replace',path:null,text:'新稿'}).command);
  assert.equal(repo.queries.resourceVersion(worldId,file.id,1).hash,file.blobHash);
  assert.throws(()=>plan());
  assert.equal(repo.queries.resourceVersion(worldId,file.id,2).content,Buffer.from('新稿').toString('base64'));
});
