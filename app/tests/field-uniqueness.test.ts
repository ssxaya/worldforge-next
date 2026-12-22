import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { fieldValuesError, uniqueLookup } from '../contracts/field-values.ts';
import { systemDefinitions, validateObjects, type ContentObject, type Definition } from '../backend/core/model.ts';

function field(unique: 'world'|'workspace'): Definition {
  return { id:randomUUID(), name:'编码', version:1, type:'json', marks:[], constraints:{unique}, scope:'global' };
}

test('unique lookup checks canonical values, world scope, separate definitions and replacement ownership', () => {
  const local=field('world'), global=field('workspace'), peer=field('world');
  const obj={id:'first',worldId:'A',fields:{[local.id]:[{b:2,a:1}],[global.id]:[0]}};
  const state={objects:[obj],resources:[],resourceVersions:[]};
  const lookup=uniqueLookup(state.objects,[local,global,peer]);
  const owner={id:'second',worldId:'B',kind:'entry' as const};
  for (const check of [undefined,lookup]) {
    const error=(d:Definition,values:unknown[],who=owner)=>fieldValuesError(state,d,who,values,check);
    assert.match(error(global,[0])!,/唯一/);
    assert.equal(error(global,['0',null,false]),undefined);
    assert.equal(error(global,[0],{...owner,id:'first',worldId:'A'}),undefined);
    assert.equal(error(local,[{a:1,b:2}]),undefined);
    assert.match(error(local,[{a:1,b:2}],{...owner,worldId:'A'})!,/唯一/);
    assert.equal(error(peer,[{a:1,b:2}],{...owner,worldId:'A'}),undefined);
    assert.match(error(local,[false,false])!,/唯一/);
    assert.equal(error(local,[]),undefined);
  }
});

test('validation reads a unique field a bounded number of times per object, even for late duplicates', () => {
  const d=field('workspace');
  let reads=0;
  const objects:ContentObject[]=Array.from({length:1000},(_,i)=>{
    const id=String(i);
    return {id,worldId:'A',fields:{
      'sys.id':[id],'sys.kind':['entry'],'sys.created':['t'],'sys.updated':['t'],'sys.version':[1],
      get [d.id]() {reads++;return [i];},
    }};
  });
  const input={objects,definitions:[...systemDefinitions(),d],resources:[],resourceVersions:[],worlds:[{id:'A',rootId:'A'}]};
  validateObjects(input,objects);
  assert(reads>=objects.length && reads<=objects.length*3);
  const duplicate={id:'last',worldId:'B',fields:{[d.id]:[999]}};
  assert.throws(()=>validateObjects({...input,objects:[...objects,duplicate]},objects),{
    code:'MODEL_INVALID',details:{path:'objects.999.fields.'+d.id},
  });
});
