import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { dataLocation } from '../backend/server/data-location.ts';

test('daily startup follows the released database, rejects stale pointers and keeps explicit preview overrides', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'wf-cutover-'));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  const mark = path.join(root, '.worldforge-active'), dir = path.join(root,'data-release');
  assert.equal(dataLocation(root),path.join(root,'data'));
  for (const name of ['', '../data', 'data-../test', 'data-release']) {
    writeFileSync(mark,name);
    assert.throws(()=>dataLocation(root));
  }
  mkdirSync(dir);
  const file = path.join(dir,'worldforge.sqlite');
  writeFileSync(file,'');
  assert.throws(()=>dataLocation(root));
  const db = new Database(file);
  db.exec('create table t(id int)');
  db.close();
  assert.equal(dataLocation(root),dir);
  assert.equal(dataLocation(root,'preview'),path.resolve('preview'));
});
