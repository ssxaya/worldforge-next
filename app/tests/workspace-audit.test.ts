import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {WorkspaceRepository} from '../backend/server/workspace.ts';
import {makeExample} from '../backend/core/example.ts';
import {auditCopy} from '../scripts/audit-workspace.ts';

test('offline audit detects inconsistencies without repairing or exposing data',t=>{
  const dir=mkdtempSync(join(tmpdir(),'wf-audit-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'copy.sqlite');
  assert.throws(()=>auditCopy(file));
  const {command,ids}=makeExample(0);
  const db=new Database(file);
  try{
    const repo=new WorkspaceRepository(db);
    repo.execute(command);
    repo.execute({operationId:crypto.randomUUID(),worldId:ids.worldB,baseRevision:1,changes:[{type:'object.delete',id:ids.other}]});
  }finally{db.close();}
  function audit(){
    const before=readFileSync(file);
    const {issues}=auditCopy(file);
    assert.deepEqual(readFileSync(file),before);
    assert(!JSON.stringify(issues).includes('private-marker'));
    return issues;
  }
  function alter(sql:string,...params:unknown[]){
    const d=new Database(file);
    try{d.prepare(sql).run(...params);}finally{d.close();}
  }
  assert.deepEqual(audit(),[]);
  alter("DELETE FROM core_resource_owners WHERE id=?",ids.file);
  assert(audit().some(r=>r.table==='core_resource_owners' && r.id===ids.file && r.impact.includes('旧版本')));
  alter('CREATE TABLE saved AS SELECT * FROM core_resource_versions');
  alter("DELETE FROM core_resource_versions WHERE id=?",ids.file);
  assert(audit().some(r=>r.id===ids.file && r.problem.includes('版本缺失') && r.impact.includes('未完成')));
  alter('INSERT INTO core_resource_versions SELECT * FROM saved');
  alter("UPDATE core_objects SET data=json_set(data,?,'invalid') WHERE id=?",'$.fields.'+ids.body+'[0].resource',ids.relation);
  assert(audit().some(r=>r.id===ids.relation && r.problem.includes('指定内容版本不存在')));
  alter("UPDATE core_objects SET data=json_set(data,?,?) WHERE id=?",'$.fields.'+ids.body+'[0].resource',ids.file,ids.relation);
  alter("UPDATE core_directory SET title='private-marker' WHERE id=?",ids.alice);
  alter('DELETE FROM core_field_search WHERE objectId=?',ids.alice);
  alter('DELETE FROM core_references WHERE targetId=?',ids.bob);
  alter("DELETE FROM core_version_info");
  const found=audit().map(r=>r.table);
  for(const table of ['core_directory','core_field_search','core_references','core_version_info']) assert(found.includes(table),table);
  alter("INSERT INTO core_identities VALUES(NULL,'objects')");
  alter("UPDATE core_objects SET data=json_set(data,'$.worldId','missing') WHERE id=?",ids.alice);
  assert(audit().some(r=>r.table==='core_identities'));
  assert(audit().some(r=>r.id===ids.alice && r.problem.includes('世界')));
  alter("UPDATE core_objects SET data=json_set(data,'$.id','different') WHERE id=?",ids.bob);
  assert(audit().some(r=>r.id===ids.bob && r.problem.includes('身份')));
  alter('PRAGMA user_version=999');
  assert.throws(()=>auditCopy(file));
});

test('audit reports detached checkpoints without including private notes or proposals',async t=>{
  const {createApplication}=await import('../backend/server/http.ts');
  const dataDir=mkdtempSync(join(tmpdir(),'wf-audit-tasks-'));
  t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
  const app=await createApplication({dataDir});
  const id=crypto.randomUUID();
  try {
    app.store.db.prepare('INSERT INTO agent_reading_notes VALUES (?,0,1,?)').run(id,'private-marker');
    app.store.db.prepare('INSERT INTO agent_proposal_parts VALUES (?,?)').run(id,'private-marker');
  }finally{await app.close();}
  const {issues}=auditCopy(join(dataDir,'worldforge.sqlite'));
  assert.deepEqual(issues.map(r=>r.table).sort(),['agent_proposal_parts','agent_reading_notes']);
  assert(issues.every(r=>r.id===id && r.impact.includes('恢复')));
  assert(!JSON.stringify(issues).includes('private-marker'));
});
