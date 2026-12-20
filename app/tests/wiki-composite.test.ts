import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { bodyRefs, command, encodeText, isFolder, locationsOf, newObject, newWorld, resourceText, titleOf } from '../client/wiki.ts';
import type { DefinitionInput } from '../contracts/workspace.ts';
import { WorkspaceRepository } from '../backend/server/workspace.ts';
import { compileComposite, compositeInput, selectComposite } from '../backend/server/wiki-composite.ts';

const uuid = () => crypto.randomUUID();
const set = (name:string,...values:string[]) => ({name,op:'set' as const,values});
const text = '1221 年加入，1221 年离开。';
function fixture(t:{after(fn:()=>void):void}) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  const repo = new WorkspaceRepository(db);
  const world = newWorld(repo.read(),'雾海','');
  repo.execute(world.command);
  const worldId = world.worldId;
  function field(name:string,type:DefinitionInput['type'],constraints:DefinitionInput['constraints'] = {}) {
    const id = uuid();
    repo.execute(command(repo.read(),worldId,[{type:'definition.put',definition:{name,type,id,constraints,marks:[]}}]));
    return id;
  }
  const alias = field('别名','text'), age = field('年龄','number',{min:0,max:100}), retired = field('退役','boolean');
  const choice = field('阵营','choice',{options:['西岸','北方']}), link = field('官网','link'), friend = field('朋友','reference');
  const data = field('备注','json'), source = field('原稿','resource');
  function folder(name:string,location?:string) {
    const f = newObject(repo.read(),worldId,name,'entry',[],[],true,location);
    repo.execute(f.command);
    return f.id;
  }
  const old = folder('旧港'), newer = folder('新港',old);
  const hero = newObject(repo.read(),worldId,'小岚','entry',[],[],false,old,undefined,{[alias]:['小蓝'],[age]:[10]});
  for (const c of hero.command.changes) if (c.type === 'resource.put') c.content = encodeText(text);
  repo.execute(hero.command);
  const state = repo.read(false);
  const row = state.objects.find(r => r.id === hero.id)!;
  const {resource:resourceId,version} = bodyRefs(state,row)[0]!;
  const evidence = [{resourceId,version,worldId,start:0,end:text.length,excerpt:text,path:'正文'}];
  const start = text.lastIndexOf('1221');
  const edit = {resourceId,version,start,end:start+4,original:'1221',replacement:'1223',detach:false};
  const request = compositeInput.parse({action:'edit',targetId:hero.id,title:'晓岚',aliasField:'别名',
    fields:[set('年龄','22'),set('退役','false')],locations:[{op:'add',id:newer}],bodies:[edit]});
  const seed = uuid();
  const empty = { ...request, title:null,aliasField:null,fields:[],locations:[],bodies:[] };
  const compile = (input = request,deny = '',proof = evidence) =>
    compileComposite(repo,state,worldId,input,target => target.id !== deny,proof,seed);
  return {repo,worldId,row,state,alias,age,retired,choice,link,friend,data,source,old,newer,request,compile,empty,resourceId,edit,evidence};
}

test('one version for rename, alias, typed values, locations and the second year', t => {
  const f = fixture(t);
  const result = f.compile();
  assert.deepEqual(result,f.compile());
  assert.equal(f.repo.read().revision,f.state.revision);
  assert.equal(result.items.length,6);
  f.repo.execute(result.command);
  const state = f.repo.read(), row = state.objects.find(o => o.id === f.row.id)!;
  assert.equal(state.revision,f.state.revision+1);
  assert.equal(titleOf(state,row),'晓岚');
  assert.deepEqual(row.fields[f.alias],['小蓝','小岚']);
  assert.deepEqual(row.fields[f.age],[22]);
  assert.deepEqual(row.fields[f.retired],[false]);
  assert.deepEqual(locationsOf(state,row),[f.old,f.newer]);
  assert.equal(resourceText(state,f.resourceId,2),'1221 年加入，1223 年离开。');
  assert.throws(() => f.compile());
});

test('reject invalid or inaccessible components and do not write the rest', t => {
  const f = fixture(t);
  for (const change of [set('年龄','101'),set('年龄',''),set('阵营','错'),set('退役','0'),set('官网','javascript:1'),
    set('sys.id',uuid()),set('备注','{'),set('朋友',uuid()),set('原稿',JSON.stringify({resource:f.resourceId,version:42}))])
    assert.throws(() => f.compile({...f.request,fields:[change]}));
  for (const id of [f.age,f.newer,f.row.id,f.resourceId]) assert.throws(() => f.compile(f.request,id));
  for (const edit of [{...f.edit,end:100},{...f.edit,version:2},{...f.edit,original:'错'}])
    assert.throws(() => f.compile({...f.request,bodies:[edit]}));
  assert.throws(() => f.compile(f.request,'',[]));
  assert.throws(() => f.compile({...f.request,bodies:[f.edit,f.edit]}));
  assert.equal(f.repo.read().revision,f.state.revision);
});

test('select only one change, leave untouched fields and resources intact', t => {
  const f = fixture(t);
  const select = (...ids:string[]) => selectComposite(f.request,ids,f.state,f.worldId);
  assert.throws(() => select('field:'+f.alias));
  assert.throws(() => select('missing'));
  const change = f.compile(select('field:'+f.age));
  assert.deepEqual(change.command.changes,[{type:'object.update',id:f.row.id,set:{[f.age]:[22]},unset:[]}]);
});

test('typed values, multi-value add, remove, clear and unset remain distinct', t => {
  const f = fixture(t);
  const values = [set('官网','https://example.org'),set('阵营','北方'),set('备注','{"a":[false,0]}'),
    set('朋友',f.newer),set('原稿',JSON.stringify({resource:f.resourceId,version:1}))];
  const result = f.compile({...f.empty,fields:values});
  const update = result.command.changes[0]!;
  assert.equal(update.type,'object.update');
  assert.deepEqual(update.set,{[f.link]:['https://example.org'],[f.choice]:['北方'],[f.data]:[{a:[false,0]}],
    [f.friend]:[{ref:f.newer}],[f.source]:[{resource:f.resourceId,version:1}]});
  for (const op of ['add','remove','clear','unset'] as const) {
    const result = f.compile({...f.empty,fields:[{name:'别名',op,values:op === 'add' ? ['岚'] : op === 'remove' ? ['小蓝'] : []}]});
    const c = result.command.changes[0]!;
    assert.equal(c.type,'object.update');
    if (op === 'unset') assert.deepEqual(c.unset,[f.alias]);
    else assert.deepEqual(c.set?.[f.alias],op === 'add' ? ['小蓝','岚'] : []);
  }
});

test('directory cycles stop, new folders and copies have stable independent identities',t => {
  const f = fixture(t);
  assert.throws(() => f.compile({...f.empty,targetId:f.old,locations:[{op:'move',id:f.newer}]}));
  for (const action of ['folder','create','copy'] as const) {
    const input = {...f.empty,action,targetId:action === 'copy' ? f.row.id : null,title:'新名'};
    const plan = f.compile(input);
    assert.deepEqual(plan,f.compile(input));
    const prepared = f.repo.prepare(plan.command);
    assert.ok('state' in prepared);
    const row = prepared.state.objects.find(o => o.id === plan.entryId)!;
    assert.equal(isFolder(prepared.state,row),action === 'folder');
    assert.notEqual(plan.entryId,f.row.id);
    if (action === 'copy') {
      const ref = bodyRefs(prepared.state,row)[0]!;
      assert.notEqual(ref.resource,f.resourceId);
      assert.equal(resourceText(prepared.state,ref.resource,1),text);
    }
  }
});
