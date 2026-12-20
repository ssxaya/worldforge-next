import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { newWorld,relationDefinitionCommand } from '../client/wiki.ts';
import { WorkspaceRepository } from '../backend/server/workspace.ts';
import {compileBatch} from '../backend/server/wiki-batch.ts';
import {spells} from './batch-fixture.ts';
import type {BatchInput} from '../contracts/world-agent.ts';

function setup(t:{after(fn:()=>void):void},count:number) {
  const db=new Database(':memory:'); t.after(()=>db.close());
  let fail=false;
  const repo=new WorkspaceRepository(db,undefined,stage=>{if(stage==='beforeHistory'&&fail){fail=false;throw Error('fault');}});
  const world=newWorld(repo.read(),'术典','');repo.execute(world.command);
  const w=world.worldId, seed=crypto.randomUUID();
  const fixture=spells(repo.read(),w,count);
  repo.execute(fixture.command);
  const state=repo.read();
  const plan=(input:BatchInput=fixture.input,blocked='',selection?:string[])=>compileBatch(repo,state,w,input,
    t=>t.id!==blocked,[],seed,selection);
  return {...fixture,state,plan,repo,fault:()=>{fail=true;}};
}
test('8 条固定耗魔包括零，保留 4 个例外，手动缩小只改一条',t=>{
  const {plan,repo,dest,ids,input}=setup(t,12);
  const result=plan();
  assert.equal(result.items.length,8);
  assert.equal(result.notes.length,4);
  assert.throws(()=>plan(input,ids[11]));
  assert.equal(plan(input,'',[result.items[0]!.id]).command.changes.length,1);
  repo.execute(result.command);
  const data=repo.read();
  for(const [i,id] of ids.entries()) assert.deepEqual(data.objects.find(o=>o.id===id)!.fields[dest],i<8?[i]:undefined);
});
test('300 条，末项越界或历史写入失败整组为零，重试与重复回执只生效一次',t=>{
  const {plan,repo,state,ids,fault,dest}=setup(t,300);
  const before=repo.history().length;
  const {command}=plan();
  assert.equal(command.changes.length,300);
  const invalid=structuredClone(command);
  invalid.changes[299]={type:'object.update',id:ids[299]!,set:{[dest]:[301]}};
  assert.throws(()=>repo.execute(invalid));
  assert.deepEqual(repo.read(),state);
  fault();
  assert.throws(()=>repo.execute(command),/fault/);
  assert.deepEqual(repo.read(),state);
  const receipt=repo.execute(plan().command);
  assert.deepEqual(repo.execute(command),receipt);
  assert.equal(repo.history().length,before+1);
  assert.equal(repo.read().objects.filter(o=>o.fields[dest]).length,300);
});

test('按世界字段无损迁移，无法转数字的对象逐项列出',t=>{
  const {input,src,plan}=setup(t,12);
  const next:BatchInput={...input,fill:null,definition:{id:src,op:'alter',type:'number',name:'耗魔说明',
    comment:'固定值',constraints:null,replace:[]}};
  assert.throws(()=>plan(next),/(?=.*法术8)(?=.*法术9)(?=.*法术10)/);
  const other=setup(t,3);
  other.repo.execute(other.plan({...next,definition:{...next.definition!,id:other.src}}).command);
  assert.equal(other.repo.read().definitions.find(d=>d.id===other.src)!.type,'number');
  assert.deepEqual(other.repo.read().objects.find(o=>o.id===other.ids[0])!.fields[other.src],[0]);
});
test('同组更新关系模板与独立对象，不能在未读模板时改配置',t=>{
  const {input,state,repo,src,dest,ids}=setup(t,3);
  const world=state.worlds[0]!.id;
  const temp=relationDefinitionCommand(state,world,'施法',[{fieldId:src}]);
  repo.execute(temp.command);
  const next:BatchInput={...input,fill:null,template:{id:temp.id,add:[dest],remove:[src]},
    edits:[{action:'edit',targetId:ids[0]!,fields:[{name:'耗魔',values:['2'],op:'set'}],
      locations:[],bodies:[],aliasField:null,title:null}]};
  const run=(deny='')=>compileBatch(repo,repo.read(),world,next,t=>t.id!==deny,[],crypto.randomUUID());
  assert.throws(()=>run(temp.id));
  const result=run();
  assert.equal(result.items.length,2);
  repo.execute(result.command);
  assert.deepEqual(repo.read().objects.find(o=>o.id===ids[0])!.fields[dest],[2]);
});
