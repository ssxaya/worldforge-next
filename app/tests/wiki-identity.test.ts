import { recover } from '../backend/server/recovery.ts';
import { initialPolicy } from '../backend/core/authorization.ts';
import { matchesComposite } from '../backend/server/composite-intent.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { newObject, newWorld, valuesFor } from '../client/wiki.ts';
import { WorkspaceRepository } from '../backend/server/workspace.ts';
import { compileIdentity } from '../backend/server/wiki-identity.ts';
import type { IdentityInput } from '../contracts/world-agent.ts';

function setup(t:{after(fn:()=>void):void}) {
  const db=new Database(':memory:'); t.after(()=>db.close());
  const repo=new WorkspaceRepository(db);
  const world=newWorld(repo.read(),'北境','');repo.execute(world.command);
  const w=world.worldId;
  function add(name:string,from:string[]=[],to:string[]=[]) {
    const x=newObject(repo.read(),w,name,from.length?'relation':'entry',from,to);
    repo.execute(x.command);return x.id;
  }
  const a=add('安'),b=add('船主'),c=add('海运社'),edge=add('任职',[a,b],[c]);
  const state=repo.read(),seed=crypto.randomUUID();
  function plan(input:Partial<IdentityInput>,blocked=''){
    return compileIdentity(repo,state,w,{action:'identity',op:'unlink',targetId:edge,otherId:null,title:null,
      from:[],to:[],fields:[],redirects:[],...input},t=>t.id!==blocked,seed);
  }
  return {a,b,c,edge,plan,repo,state,w};
}
test('解除和反转关系不清空端点、不删人物，受保护目标或旧预览停止',t=>{
  const {a,b,c,edge,plan,repo}=setup(t);
  assert.throws(()=>plan({},c));
  assert.throws(()=>plan({op:'delete',targetId:a}));
  const old=plan({});
  repo.execute(plan({op:'reverse'}).command);
  const state=repo.read(),row=state.objects.find(o=>o.id===edge)!;
  assert.deepEqual(valuesFor(state,row,'source'),[{ref:c}]);
  assert.deepEqual(valuesFor(state,row,'target'),[{ref:a},{ref:b}]);
  assert.throws(()=>repo.execute(old.command));
});
test('合并必须逐项决定引用，拒绝合并后重复端点，独立删除保留原件',t=>{
  const {a,b,c,edge,plan,repo,state}=setup(t);
  const fieldId=state.definitions.find(d=>d.marks.includes('source'))!.id;
  assert.throws(()=>plan({op:'merge',targetId:a,otherId:c}));
  assert.throws(()=>plan({op:'merge',targetId:a,otherId:b,redirects:[{ownerId:edge,fieldId}]}));
  repo.execute(plan({}).command);
  assert.ok(repo.read().objects.some(o=>o.id===a));
  assert.deepEqual(repo.read().resources,state.resources);
});

test('合并改指端点，再撤回保留后续独立改名和原身份',t=>{
  const {a,c,edge,plan,repo,state,w}=setup(t);
  const d=newObject(state,w,'安娜','entry');
  repo.execute(d.command);
  const snapshot=repo.read();
  const source=state.definitions.find(d=>d.marks.includes('source'))!.id;
  const body=state.definitions.find(d=>d.marks.includes('body'))!.id;
  const name=state.definitions.find(d=>d.marks.includes('title'))!.id;
  const merged=compileIdentity(repo,snapshot,w,{action:'identity',op:'merge',targetId:a,otherId:d.id,title:null,
    from:[],to:[],fields:[{fieldId:body,mode:'combine'}],redirects:[{ownerId:edge,fieldId:source}]},()=>true,crypto.randomUUID());
  repo.execute(merged.command);
  assert.ok(repo.references().some(r=>r.ownerId===edge && r.targetId===d.id));
  repo.execute({operationId:crypto.randomUUID(),worldId:w,baseRevision:repo.read().revision,
    changes:[{type:'object.update',id:c,set:{[name]:['岛社']}}]});
  const view={eventId:0,defaults:initialPolicy(),sessions:[],tasks:[],protections:[]};
  const request={worldId:w,operationId:crypto.randomUUID(),scope:{kind:'operation' as const,id:merged.command.operationId}};
  const preview=recover(repo,view,request);
  assert.ok(preview.token,JSON.stringify(preview.blockers));
  assert.ok(recover(repo,view,{...request,confirm:preview.token}).receipt);
  assert.ok(repo.references().some(r=>r.ownerId===edge && r.targetId===a));
  assert.deepEqual(repo.read().objects.find(o=>o.id===c)!.fields[name],['岛社']);
  assert.throws(()=>plan({}));
});
test('明确删除与歧义分开，预览后新增引用拒绝整次删除',t=>{
  const {w,repo,state,a}=setup(t);
  const entry=newObject(state,w,'洛塔','entry');
  repo.execute(entry.command);
  const snapshot=repo.read(),input:IdentityInput={action:'identity',op:'delete',targetId:entry.id,otherId:null,title:null,
    from:[],to:[],fields:[],redirects:[]};
  const run=(blocked='')=>compileIdentity(repo,snapshot,w,input,t=>t.id!==blocked,crypto.randomUUID());
  assert.throws(()=>run(entry.id));
  const {command,...result}=run();
  const matches=(prompt:string)=>matchesComposite(prompt,{...result,reason:'删除',revision:snapshot.revision,basis:'user',input},
    snapshot,{worldId:w,prompt,sources:[],objects:[],expectedModelRevision:0});
  assert.ok(!matches('从骑士团里删掉洛塔'));
  assert.ok(matches('删除洛塔条目'));
  repo.execute(newObject(snapshot,w,'任职','relation',[entry.id],[a]).command);
  assert.throws(()=>repo.execute(command));
  assert.ok(repo.read().objects.some(o=>o.id===entry.id));
});
