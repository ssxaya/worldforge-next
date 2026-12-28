import assert from 'node:assert/strict';
import {test} from 'node:test';
import Database from 'better-sqlite3';
import {CreationBatches, proposalParameters} from '../backend/server/creation-batches.ts';

const questions = (n:number,prefix='已知')=>Array.from({length:n},(_,i)=>prefix+i);
const entry = {key:'gate',title:'北门',concept:'地点',basis:{kind:'candidate'}};
const check = ()=>{};
test('先出骨架再补正文，保留字段、依据与关系，拒绝换目标或跨依据拼接',()=>{
  const db=new Database(':memory:');
  try {
    db.exec('CREATE TABLE agent_proposal_parts(task TEXT PRIMARY KEY,data TEXT NOT NULL)');
    const open=(id:string,bodies?:boolean)=>new CreationBatches(db,id,check,bodies);
    const basis={kind:'idea',excerpt:'北门在西岸，入夜关闭。'};
    const bank={name:'位置',value:'西岸'};
    const time={name:'闭门时间',value:'黄昏'};
    const gate={...entry,basis,fields:[bank,time]};
    const port={...entry,key:'port',title:'河港',body:'河港在北门附近。'};
    const relations=[{title:'通向',source:'port',target:'gate',basis:entry.basis}];
    const start={message:'骨架',more:true,structure:{entries:[gate,port],relations}};
    const body={...entry,basis,body:'北门在西岸，入夜关闭。'};
    const finish=(row:object)=>({message:'正文',more:false,structure:{entries:[row],relations:[]}});
    open('new',true).submit(start,check);
    const result=open('new',true).submit(finish(body),check).reply!.structure!;
    assert.deepEqual(result.entries,[{...gate,body:body.body},port]);
    assert.deepEqual(result.relations,relations);
    const corrected={...time,value:'入夜'};
    const amended=open('new',true).submit(finish({...body,fields:[corrected]}),check).reply!.structure!;
    assert.deepEqual(amended.entries[0]!.fields,[bank,corrected]);
    const other={kind:'idea',excerpt:'东门在东岸。'};
    assert.throws(()=>open('new',true).submit(finish({...body,basis:other}),check),/basis/);
    assert.deepEqual(open('new',true).review(check).structure!.entries[0],gate);
    const extra=Array.from({length:5},(_,i)=>({name:'新增'+i,value:'值'}));
    assert.throws(()=>open('new',true).submit(finish({...body,fields:extra}),check),/fields/);
    assert.deepEqual(open('new',true).review(check).structure!.entries[0],gate);
    const existing={...gate,existingId:crypto.randomUUID()};
    open('linked',true).submit({...start,structure:{entries:[existing],relations:[]}},check);
    assert.throws(()=>open('linked',true).submit(finish(body),check),/existingId/);
    assert.deepEqual(open('linked',true).review(check).structure!.entries[0],existing);
    open('legacy').submit(start,check);
    assert.deepEqual(open('legacy').submit(finish(body),check).reply!.structure!.entries[0],body);
  }finally{db.close();}
});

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

test('十条只补两条，重启保留已用次数、关系、来源和手工正文',()=>{
  const db=new Database(':memory:');
  try {
    db.exec('CREATE TABLE agent_proposal_parts(task TEXT PRIMARY KEY,data TEXT NOT NULL)');
    const open=()=>new CreationBatches(db,'fog',check,true);
    const entries=Array.from({length:10},(_,i)=>({...entry,key:'p'+i,title:'港'+i,body:i===2?'  ':i===7?'# 港7':'手填'+i}));
    const relations=[{source:'p2',target:'p7',title:'相连',basis:entry.basis}];
    const draft=open().submit({message:'港口',structure:{entries,relations}},check);
    assert.match(draft.feedback!,/p2,p7$/);
    const resume=open();
    assert.equal(resume.repairSpent,undefined);
    assert.match(resume.review(check).reviewNotes!.join(),/港2.*港7/);
    resume.beginRepair();
    assert.equal(open().repairSpent,true);
    const repaired=resume.submit({bodyPatches:[{key:'p2',body:'第二港。'},{key:'p7',body:'第七港。'},{key:'p1',body:'误写'}],
      structure:{relations:[]},message:'误写'},check).reply!;
    assert.equal(repaired.message,'港口');
    assert.deepEqual(repaired.structure!.relations,relations);
    assert.deepEqual(repaired.structure!.entries,entries.map((e,i)=>i===2||i===7?{...e,body:i===2?'第二港。':'第七港。'}:e));
    const frame=new CreationBatches(db,'frame',check,false);
    assert.equal(frame.submit({message:'框架',structure:{entries:[entry]}},check).reply!.reviewNotes,undefined);
    const ignored=frame.submit({message:'框架',structure:{entries:[{...entry,body:'不应写入。',bodyGap:'忽略'}]}},check).reply!;
    assert.deepEqual(ignored.structure!.entries,[entry]);
    const legacy=new CreationBatches(db,'old',check);
    assert.equal(legacy.submit({message:'旧请求',structure:{entries:[{...entry,body:'仍需保存。'}]}},check).reply!.structure!.entries[0]!.body,'仍需保存。');
    const sparse=new CreationBatches(db,'sparse',check,true);
    assert.match(sparse.submit({message:'只有地名',structure:{entries:[{...entry,bodyGap:'只有地名'}]}},check).reply!.reviewNotes!.join(),/只有地名/);
    assert.throws(()=>new CreationBatches(db,'long',check,true).submit({message:'过长',structure:{entries:[{...entry,body:'文'.repeat(4001)}]}},check),/4000/);
  }finally{db.close();}
});
