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
