import type Database from 'better-sqlite3';

export const WORKSPACE_DB_VERSION = 5;

export function supportedVersion(db:Database.Database) {
  const version=Number(db.pragma('user_version',{simple:true}));
  if (version > WORKSPACE_DB_VERSION) throw new Error('数据版本较新，请使用对应版本的程序。');
  return version;
}

export function advanceVersion(db:Database.Database, next:1|3|4|5) {
  if (!db.inTransaction) throw new Error('数据版本必须与对应的资料一起提交。');
  if (supportedVersion(db)<next) db.pragma('user_version = '+next);
}

export function migrateWorkspace(db:Database.Database, directory:()=>void, tasks:()=>void) {
  const initial=supportedVersion(db);
  if (initial<3) { directory(); advanceVersion(db,3); }
  if (initial<4) { tasks(); advanceVersion(db,4); }
}

// Keep version 4 readable until the first chunk is committed. Older readers would
// interpret the placeholder for a chunked resource as an empty file.
export function requireChunkReader(db:Database.Database) {
  advanceVersion(db,5);
}
