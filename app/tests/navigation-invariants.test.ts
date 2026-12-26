import {test} from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {WorkspaceRepository} from '../backend/server/workspace.ts';
import {command,newWorld} from '../client/wiki.ts';
import type {Change} from '../contracts/workspace.ts';

test('最终目录允许菱形和知识循环，拒绝无效目标和环，失败不留历史', t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  const repo = new WorkspaceRepository(db);
  const a = newWorld(repo.read(),'甲','',undefined,'created');
  repo.execute(a.command);
  const b = newWorld(repo.read(),'乙','',undefined,'created');
  repo.execute(b.command);
  const id = () => crypto.randomUUID();
  const nav=id(), flag=id(), other=id(), root=id(), l=id(), r=id(), leaf=id(), page=id(), foreign=id();
  const refs = (...ids:string[]) => ids.map(ref => ({ref}));
  const put = (key:string,...parents:string[]):Change => ({type:'object.create',kind:'entry',
    worldId:key===foreign?b.worldId:a.worldId,id:key,fields:{[flag]:[key!==page],[nav]:refs(...parents)}});
  const cmd = (...changes:Change[]) => command(repo.read(),a.worldId,changes);
  repo.execute(cmd(
    {type:'definition.put',definition:{id:flag,scope:'global',name:'文件夹',type:'boolean',marks:['navigation-folder'],constraints:{}}},
    {type:'definition.put',definition:{id:nav,scope:'global',name:'位置',type:'reference',marks:['navigation'],constraints:{}}},
    {type:'definition.put',definition:{id:other,scope:'global',name:'关联',type:'reference',marks:[],constraints:{}}},
    put(root),put(l,root),put(r,root),put(leaf,l,r),put(page,leaf)));
  repo.execute(command(repo.read(),b.worldId,[put(foreign)]));
  repo.execute(cmd({type:'object.update',id:l,set:{[other]:refs(r)}},{type:'object.update',id:r,set:{[other]:refs(l)}}));
  const before = repo.read(), history = repo.history(), index=repo.references();
  const x=id(), y=id();
  const bad = {status:422,code:'MODEL_INVALID'};
  assert.throws(()=>repo.execute(cmd(put(x,y),put(y,x))),bad);
  for(const target of [root,leaf,page,foreign]) {
    const update=cmd({type:'object.update',id:root,set:{[nav]:refs(target)}});
    assert.throws(()=>repo.execute(update),bad);
    assert.throws(()=>repo.prepare(update,{actor:'agent',taskId:id()}),bad);
    assert.throws(()=>repo.prepareRecovery(update,{requestHash:'test',scope:{kind:'version',revision:1},operations:[]}),bad);
  }
  assert.throws(()=>repo.execute(cmd({type:'object.update',id:root,unset:[flag]})),bad);
  assert.deepEqual(repo.read(),before);
  assert.deepEqual(repo.history(),history);
  assert.deepEqual(repo.references(),index);
  repo.execute(cmd({type:'object.update',id:root,set:{[nav]:refs(leaf)}},{type:'object.update',id:leaf,unset:[nav]}));
});
