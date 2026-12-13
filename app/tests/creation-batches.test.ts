import assert from 'node:assert/strict';
import {test} from 'node:test';
import Database from 'better-sqlite3';
import {CreationBatches, proposalParameters} from '../backend/server/creation-batches.ts';

const questions = (n:number,prefix='已知')=>Array.from({length:n},(_,i)=>prefix+i);
const entry = {key:'gate',title:'北门',concept:'地点',basis:{kind:'candidate'}};
const check = ()=>{};
test('restoring full questions tolerates 8 → 6 → 12 and misplaced arrays without losing entries',()=>{
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE agent_proposal_parts(task TEXT PRIMARY KEY,data TEXT NOT NULL)');
    const open=()=>new CreationBatches(db,'a',()=>{});
    open().submit({message:'首批',more:true,structure:{entries:[entry],relations:[],openQuestions:questions(12)}},check);
    for(const n of [8,6,12,10]){
      const saved=open().summary!;
      assert.equal(saved.remaining.openQuestions,0);
      assert.deepEqual(saved.openQuestions,questions(12));
      const x=open().submit({message:'继续',more:true,structure:{entries:[],relations:[],openQuestions:questions(n,'补充')}},check);
      assert.match(x.feedback!,/剩余/);
    }
    const result=open().submit({message:'末批',openQuestions:questions(3,'其他'),structure:{
      entries:[{...entry,key:'port',title:'港口'}],relations:[{source:'port',target:'gate',title:'通向',basis:entry.basis}]}},check);
    assert.equal(result.reply?.structure?.entries.length,2);
    assert.equal(result.reply?.structure?.relations.length,1);
    assert.deepEqual(result.reply?.structure?.openQuestions,questions(12));
    assert.equal(proposalParameters(true).additionalProperties,false);
  }finally{db.close();}
});

test('a bad side field and a missing key never discard independent rows or create dangling edges',()=>{
  const db=new Database(':memory:');
  try {
    db.exec('CREATE TABLE agent_proposal_parts(task TEXT PRIMARY KEY,data TEXT NOT NULL)');
    const b=new CreationBatches(db,'a',()=>{});
    assert.throws(()=>b.submit({message:'首批',structure:{entries:[entry,{title:'港口',concept:'地点',basis:entry.basis},
      {key:'bad',title:'',concept:'未知'}],relations:[{title:'关联',source:'gate',target:'bad',basis:entry.basis}],
      openQuestions:['疑问','疑问',null]}},check));
    const draft=b.review(check);
    assert.equal(draft.structure?.entries.length,2);
    assert.equal(draft.structure?.relations.length,0);
    assert.deepEqual(draft.structure?.openQuestions,['疑问']);
    assert.ok(draft.reviewNotes?.length);
    assert.equal(b.summary?.missing.includes('bad'),true);
  }finally{db.close();}
});
