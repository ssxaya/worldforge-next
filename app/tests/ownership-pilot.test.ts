// Offline experiment only. No application entry point opens or migrates a user database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { WorkspaceRepository } from '../backend/server/workspace.ts';
import { makeExample } from '../backend/core/example.ts';
import { auditCopy } from '../scripts/audit-workspace.ts';
import { WORKSPACE_DB_VERSION } from '../backend/server/storage-version.ts';

function experiment(db:Database.Database, interrupt=false) {
  assert.equal(db.pragma('foreign_keys',{simple:true}),1);
  db.transaction(()=>{
    db.exec(`CREATE TABLE trial_objects (
        id TEXT PRIMARY KEY NOT NULL,
        data TEXT NOT NULL CHECK(json_valid(data)) CHECK(json_type(data,'$.id') IS 'text' AND json_extract(data,'$.id') IS id),
        worldId TEXT GENERATED ALWAYS AS (json_extract(data,'$.worldId')) VIRTUAL NOT NULL
          REFERENCES core_worlds(id) DEFERRABLE INITIALLY DEFERRED
      );
      INSERT INTO trial_objects(id,data) SELECT id,data FROM core_objects;
      DROP TABLE core_objects;
      ALTER TABLE trial_objects RENAME TO core_objects;
      CREATE INDEX core_objects_world ON core_objects(worldId,id);`);
    if(interrupt) throw Error('interrupted');
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
    assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
  })();
}

test('disposable ownership migration: abort, replay, compare, reject orphans and reopen original backup',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wf-ownership-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const original=join(dir,'seed.sqlite'), backup=join(dir,'backup.sqlite'), trial=join(dir,'trial.sqlite');
  const {command,ids}=makeExample(0);
  const src=new Database(original);
  try {
    const repo=new WorkspaceRepository(src);
    repo.execute(command);
    await src.backup(backup);
    await src.backup(trial);
  } finally {src.close();}
  const originalBytes=readFileSync(original);
  assert.deepEqual(auditCopy(backup).issues,[]);
  assert.deepEqual(auditCopy(trial).issues,[]);
  const copy=new Database(trial);
  const old=new Database(backup,{readonly:true});
  try {
    const version=copy.pragma('user_version',{simple:true});
    assert.throws(()=>experiment(copy,true),/interrupted/);
    assert.equal(copy.pragma('user_version',{simple:true}),version);
    assert.deepEqual(copy.pragma('foreign_key_list(core_objects)'),[]);
    experiment(copy);
    for(const name of old.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'core_*'").pluck().all() as string[]){
      const sql='SELECT * FROM '+name+' ORDER BY rowid';
      assert.deepEqual(copy.prepare(sql).all(),old.prepare(sql).all());
    }
    const repo=new WorkspaceRepository(copy);
    const id=randomUUID();
    const put=copy.prepare('INSERT INTO core_objects(id,data) VALUES (?,?)');
    const row={id,worldId:ids.worldA};
    assert.throws(()=>put.run(id,JSON.stringify({...row,worldId:randomUUID()})),/FOREIGN KEY/);
    assert.throws(()=>put.run(id,JSON.stringify({id})),/NOT NULL/);
    assert.throws(()=>put.run(null,JSON.stringify(row)),/NOT NULL/);
    assert.throws(()=>put.run(id,JSON.stringify({...row,id:randomUUID()})),/CHECK/);
    assert.throws(()=>copy.prepare('DELETE FROM core_worlds WHERE id=?').run(ids.worldA),/FOREIGN KEY/);
    const world=randomUUID();
    repo.execute({operationId:randomUUID(),baseRevision:1,changes:[{type:'world.create',id:world}]});
    for(const deleted of [true,false])repo.execute({operationId:randomUUID(),worldId:world,
      baseRevision:repo.queries.revision(),changes:[{type:'world.set-deleted',id:world,deleted}]});
    assert(repo.read().objects.some(o=>o.id===world));
    const changes=[{type:'object.update',id:ids.alice,set:{[ids.name!]:['试点']}}];
    const save={operationId:randomUUID(),worldId:ids.worldA,baseRevision:4,changes};
    assert.deepEqual(repo.execute(save),repo.execute(save));
    assert.deepEqual(copy.pragma('foreign_key_check'),[]);
  } finally {old.close();copy.close();}
  assert.deepEqual(auditCopy(trial).issues,[]);
  const future=new Database(trial);
  try {
    // Simulate the eventual version barrier on the disposable copy only.
    future.pragma('user_version = '+(WORKSPACE_DB_VERSION+1));
    assert.throws(()=>new WorkspaceRepository(future),/版本较新/);
  } finally {future.close();}
  assert.deepEqual(readFileSync(original),originalBytes);
  const restored=new Database(backup);
  try {
    const repo=new WorkspaceRepository(restored);
    assert.equal(repo.queries.revision(),1);
    assert.deepEqual(repo.execute(command),{operationId:command.operationId,revision:1});
  } finally {restored.close();}
});

test('a pre-existing orphan blocks the trial instead of deleting or silently repairing records',()=>{
  const db=new Database(':memory:');
  try{
    const repo=new WorkspaceRepository(db);
    const {command,ids}=makeExample(0);
    repo.execute(command);
    db.prepare("UPDATE core_objects SET data=json_set(data,'$.worldId',?) WHERE id=?").run(randomUUID(),ids.bob);
    const before=db.serialize();
    assert.throws(()=>experiment(db));
    assert.deepEqual(db.serialize(),before);
  }finally{db.close();}
});
