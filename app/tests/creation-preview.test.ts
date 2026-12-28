import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createApplication } from '../backend/server/http.ts';
import { CreationModel } from '../backend/server/creation-model.ts';
import { nativeModel } from '../backend/server/native-model.ts';
import { previewResponse } from '../backend/server/creation-preview.ts';
import { command, encodeText, newWorld } from '../client/wiki.ts';
import { createWorldForgeClient } from '../client/index.ts';
import { operations, type AgentTask } from '../contracts/collaboration.ts';

const basis = {kind:'candidate', excerpt:'待核实的引用'};
const row = { key:'port', title:'海港', concept:'地点', basis, fields:[{name:'季节',value:'冬'}] };

async function fixture(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(),'wf-preview-'));
  const model = new CreationModel(undefined,{baseUrl:'http://127.0.0.1:1234',apiKey:'',model:'fixture'});
  let app = await createApplication({dataDir,model});
  const release: (()=>void)[] = [];
  function barrier() {
    let resume!:()=>void;
    const promise = new Promise<void>(resolve => { resume=resolve; });
    release.push(resume);
    return {promise,resolve:resume};
  }
  t.after(async () => {
    release.forEach(resolve => resolve());
    await app.close();
    await rm(dataDir,{recursive:true,maxRetries:5});
  });
  const { worldId, command:initial } = newWorld(app.workspace.read(),'测试世界','');
  app.workspace.execute(initial);
  const sessionId = crypto.randomUUID(), taskId = crypto.randomUUID();
  app.collaboration.action({type:'session.create',id:sessionId,name:'构思'});
  app.collaboration.action({type:'policy.update',sessionId,expectedVersion:0,policy:{
    configured:true,initiative:'respond',contribution:'create',permissions:Object.fromEntries(operations.map(op=>[op,'allow'])),
  }});
  const input = {worldId,sessionId,taskId,source:'proposal' as const};
  const start = (request:object = {}) => app.collaboration.action({
    type:'task.compose',sessionId,id:taskId,request:{worldId,phase:'foundation',mode:'suggest',prompt:'',quotes:[],expectedModelRevision:0,...request},
  });
  async function wait(check:(task:AgentTask)=>boolean) {
    for (let i=0; i<200; i++) {
      const task=app.collaboration.task(taskId);
      if (check(task)) return task;
      await delay(10);
    }
    assert.fail(JSON.stringify(app.collaboration.task(taskId)));
  }
  async function restart() {
    await app.close();
    app = await createApplication({dataDir,model});
  }
  return {get app(){return app;}, start, input, model, barrier, wait, restart};
}

test('构思实时预览按已保存版本取单行，重试不写世界，最终回复接管',async t=>{
  const f = await fixture(t);
  const {server,collaboration,workspace} = f.app;
  const initial = workspace.read(), history = workspace.history();
  const {input} = f;
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();
  assert(address && typeof address==='object');
  const api = createWorldForgeClient('http://127.0.0.1:'+address.port);
  const next = f.barrier(), done = f.barrier();
  let calls = 0;
  f.model.adapter = () => nativeModel({async *stream(){
    const call=++calls;
    if (call===3) await next.promise;
    if (call===4) await done.promise;
    if (call===1) yield {type:'tool',name:'read_world',id:'r',arguments:'{}'};
    else yield {type:'tool',name:'suggest_blueprint',id:'b'+call,arguments:JSON.stringify({
      message:'整理', more:call<4, blueprint:'海上', assessment:{established:['港口'],deferred:[]},
      structure:{entries:call===4?[]:[{...row,body:'未公开正文'+call}],relations:[]},
    })};
    yield {type:'done',reason:'tool_calls'};
  }});
  try {
    f.start();
    const task = await f.wait(task=>task.creationPreview?.sequence===1 && calls===3);
    assert.equal(task.status,'running');
    assert.doesNotMatch(JSON.stringify(await api.collaboration()), /未公开正文|待核实的引用|季节/);
    const snap = await api.creationPreview(input);
    previewResponse.parse(snap);
    assert.equal(snap.status,'snapshot');
    assert.deepEqual(snap.structure?.entries,[{key:row.key,title:row.title,concept:row.concept}]);
    assert.deepEqual(snap.bodyKeys,[row.key]);
    const detail = {...input,key:row.key,expectedSequence:snap.sequence};
    const first = await api.creationPreview(detail);
    previewResponse.parse(first);
    assert.equal(first.entry?.body,'未公开正文2');
    assert.deepEqual(first.entry?.basis,{kind:'candidate'});
    assert.equal((await api.creationPreview({...input,knownSequence:snap.sequence})).status,'unchanged');
    for (const bad of [{worldId:crypto.randomUUID()},{sessionId:crypto.randomUUID()},{taskId:crypto.randomUUID()},{key:'other'}])
      await assert.rejects(api.creationPreview({...detail,...bad}),{status:404});
    await assert.rejects(api.creationPreview({...input,key:'port'}),{status:400});
    assert.equal(collaboration.task(input.taskId).version,task.version);
    assert.equal(calls,3);
    next.resolve();
    await f.wait(task=>task.creationPreview?.sequence===2);
    assert.equal((await api.creationPreview(detail)).status,'refresh');
    assert.equal((await api.creationPreview({...detail,expectedSequence:2})).entry?.body,'未公开正文3');
    assert.deepEqual(workspace.read(), initial);
    assert.deepEqual(workspace.history(), history);
    done.resolve();
    const final = await f.wait(task=>task.status==='completed');
    assert.equal(final.creationPreview?.stage,'final');
    assert.equal(final.creationPreview?.sequence,3);
    assert.equal((await api.creationPreview(detail)).status,'final');
    assert.equal(final.conversation?.reply?.structure?.entries[0]?.body,'未公开正文3');
    assert.equal(f.app.store.db.prepare('SELECT count(*) FROM agent_proposal_parts').pluck().get(),0);
  } finally { next.resolve(); done.resolve(); }
});

test('断开后重启仍可查看有效行，悬空边暂缓，新增保护立即拒绝旧快照和详情',async t=>{
  const f = await fixture(t);
  const {input} = f;
  let calls = 0;
  f.model.adapter = () => nativeModel({async *stream(){
    if (++calls===1) yield {type:'tool',name:'read_world',id:'r',arguments:'{}'};
    else if (calls===2) yield {type:'tool',name:'suggest_blueprint',id:'b',arguments:JSON.stringify({
      message:'整理', more:true,structure:{entries:[row,{key:'bad',title:''}],relations:[{title:'去往',source:'port',target:'bad',basis}]},
    })};
    else throw new Error('本轮模拟断开');
    yield {type:'done',reason:'tool_calls'};
  }});
  f.start();
  await f.wait(task=>task.status==='failed');
  const snapshot=f.app.collaboration.creationPreview(input);
  assert.equal(snapshot.structure?.entries.length,1);
  assert.equal(snapshot.omitted,1);
  assert.equal(snapshot.missing,1);
  assert.deepEqual(snapshot.structure?.relations,[]);
  await f.restart();
  assert.deepEqual(f.app.collaboration.creationPreview(input), snapshot);
  const {collaboration} = f.app;
  collaboration.action({type:'protection.set',target:{kind:'object',id:input.worldId},enabled:true,expectedVersion:0});
  assert.throws(()=>collaboration.creationPreview({...input,knownSequence:snapshot.sequence}),{status:403});
  assert.throws(()=>collaboration.creationPreview({...input,key:'port',expectedSequence:snapshot.sequence}),{status:403});
  assert.equal(calls,3);
});

test('撤销持续读取授权使中间预览立即失效，预览请求不发起审批',async t=>{
  const f = await fixture(t);
  const {collaboration} = f.app;
  const {sessionId,taskId,worldId} = f.input;
  const {version,...policy}=collaboration.read().sessions[0]!.policy;
  collaboration.action({type:'policy.update',sessionId,expectedVersion:version,
    policy:{...policy,permissions:{...policy.permissions,read:'ask'}}});
  let calls=0;
  const last = f.barrier();
  f.model.adapter = () => nativeModel({async *stream(){
    if (++calls===1) yield {type:'tool',name:'read_world',id:'r',arguments:'{}'};
    else if (calls===2) yield {type:'tool',name:'suggest_blueprint',id:'b',arguments:JSON.stringify({
      message:'整理',more:true,structure:{entries:[row],relations:[]},
    })};
    else { await last.promise; throw new Error('模拟断开'); }
    yield {type:'done',reason:'tool_calls'};
  }});
  collaboration.action({type:'task.compose',sessionId,id:taskId,authorizeWorld:true,
    request:{worldId,phase:'foundation',mode:'apply',prompt:'',quotes:[],expectedModelRevision:0}});
  const task=await f.wait(task=>task.creationPreview?.sequence===1);
  assert.equal(task.fullWorldGrant,true);
  assert.equal(collaboration.creationPreview(f.input).status,'snapshot');
  collaboration.action({type:'session.clear-operation-grants',id:sessionId,worldId});
  const before=collaboration.task(taskId);
  assert.throws(()=>collaboration.creationPreview(f.input),{status:403});
  assert.deepEqual(collaboration.task(taskId),before);
  last.resolve();
});

test('完整整理按指定批次预览，保护和换版同时约束原批次接口',async t=>{
  const f=await fixture(t);
  const {workspace,collaboration} = f.app;
  const {worldId,taskId} = f.input;
  const resource={type:'resource.put' as const,id:crypto.randomUUID(),path:'资料/港口.md',mime:'text/markdown',worldId,content:encodeText('冬天封港')};
  workspace.execute(command(workspace.read(),worldId,[resource]));
  f.model.adapter = () => nativeModel({async *stream(request){
    if (request.tools?.length) throw new Error('本轮模拟断开');
    yield {type:'text',text:JSON.stringify({notes:'港口',structure:{entries:[{...row,basis:{kind:'source',excerpt:'封港'}}],relations:[]}})};
    yield {type:'done',reason:'stop'};
  }});
  f.start({materials:{mode:'complete',budget:4},quotes:[{worldId,resourceId:resource.id,version:1}]});
  const task=await f.wait(task=>task.status==='failed');
  assert.equal(task.creationPreview?.batchCount,1);
  const input={...f.input,source:'material' as const,batch:0};
  const snap=collaboration.creationPreview(input);
  assert.equal(snap.structure?.entries.length,1);
  assert.equal(collaboration.creationPreview({...input,key:'port',expectedSequence:snap.sequence}).entry?.basis?.start,2);
  assert.throws(()=>collaboration.creationPreview({...input,batch:1}),{status:404});
  const target={kind:'resource',id:resource.id};
  collaboration.action({type:'protection.set',target,enabled:true,expectedVersion:0});
  assert.throws(()=>collaboration.creationPreview(input),{status:403});
  assert.throws(()=>collaboration.batch(taskId,0),{status:403});
  collaboration.action({type:'protection.set',target,enabled:false,expectedVersion:1});
  workspace.execute(command(workspace.read(),worldId,[{...resource,content:encodeText('冬季通航')}]));
  assert.throws(()=>collaboration.creationPreview(input),{status:409});
  assert.throws(()=>collaboration.batch(taskId,0),{status:409});
});
