import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { AppError } from '../core/errors.ts';
import { maxWorldBytes, partSize, type PartRequest } from '../../contracts/space-materials.ts';

type Upload = { size: number; offset: number; attached: number };
export function installSpace(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS space_blobs(
    world TEXT,hash TEXT,size INTEGER NOT NULL,offset INTEGER NOT NULL,attached INTEGER DEFAULT 0,touched INTEGER,
    PRIMARY KEY(world,hash));
    CREATE INDEX IF NOT EXISTS space_orphans ON space_blobs(touched) WHERE attached=0;
    CREATE TABLE IF NOT EXISTS space_parts(world TEXT,hash TEXT,offset INTEGER,bytes BLOB NOT NULL,
      PRIMARY KEY(world,hash,offset),FOREIGN KEY(world,hash) REFERENCES space_blobs(world,hash) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS space_text(world TEXT,hash TEXT,format TEXT,size INTEGER,summary TEXT,
      PRIMARY KEY(world,hash,format));
    CREATE TABLE IF NOT EXISTS space_sections(id INTEGER PRIMARY KEY,world TEXT,hash TEXT,format TEXT,start INTEGER,body TEXT,heading TEXT,
      UNIQUE(world,hash,format,start));
    CREATE VIRTUAL TABLE IF NOT EXISTS space_terms USING fts5(terms,content='');
    CREATE TABLE IF NOT EXISTS space_vectors(section INTEGER,model TEXT,vector BLOB,PRIMARY KEY(section,model));
    CREATE TABLE IF NOT EXISTS space_batches(task TEXT,part INTEGER,data TEXT, PRIMARY KEY(task,part));
    CREATE TABLE IF NOT EXISTS space_budget(task TEXT PRIMARY KEY, used INTEGER NOT NULL, allowance INTEGER NOT NULL);`);
}

export class SpaceBlobs {
  constructor(private db: Database.Database,private assertEditableWorld:(worldId:string)=>void) {}
  private find(world: string, hash: string) {
    return this.db.prepare('SELECT size,offset,attached FROM space_blobs WHERE world=? AND hash=?').get(world, hash) as Upload | undefined;
  }

  upload({ worldId, hash, size, offset, content }: PartRequest) {
    const result = this.db.transaction(() => {
      this.assertEditableWorld(worldId);
      const current = this.find(worldId, hash);
      if (current && current.size !== size) throw new AppError('VERSION_CONFLICT', '原件大小已改变，请重新选择文件。', 409);
      const next = current?.offset ?? 0;
      if (content === undefined || next === size || offset < next) return next;
      const bytes = Buffer.from(content, 'base64');
      if (offset !== next || bytes.length !== Math.min(partSize, size - offset) || bytes.toString('base64') !== content) {
        throw new AppError('INVALID_CHUNK', '文件分块无效，请重新选择原件续传。', 422);
      }
      if (!current) {
        const expired = Date.now() - 7 * 86400000;
        this.db.prepare('DELETE FROM space_parts WHERE (world,hash) IN (SELECT world,hash FROM space_blobs WHERE attached=0 AND touched<?)').run(expired);
        this.db.prepare('DELETE FROM space_blobs WHERE attached=0 AND touched<?').run(expired);
        const total = this.db.prepare('SELECT coalesce(sum(size),0) FROM space_blobs WHERE world=?').pluck().get(worldId) as number;
        if (total + size > maxWorldBytes) throw new AppError('SPACE_LIMIT', '空间分块原件和历史版本合计已超过 5 GB。', 413);
        this.db.prepare('INSERT INTO space_blobs VALUES (?,?,?,0,0,?)').run(worldId, hash, size, Date.now());
      }
      this.db.prepare('INSERT INTO space_parts VALUES (?,?,?,?)').run(worldId, hash, next, bytes);
      const end = next + bytes.length;
      if (end === size) {
        const digest = createHash('sha256');
        for (const part of this.parts(worldId, hash)) digest.update(part);
        if (digest.digest('hex') !== hash) {
          this.db.prepare('DELETE FROM space_parts WHERE world=? AND hash=?').run(worldId, hash);
          this.db.prepare('DELETE FROM space_blobs WHERE world=? AND hash=?').run(worldId, hash);
          return -1;
        }
      }
      this.db.prepare('UPDATE space_blobs SET offset=?,touched=? WHERE world=? AND hash=?').run(end, Date.now(), worldId, hash);
      return end;
    })();
    if (result < 0) throw new AppError('HASH_MISMATCH', '原件校验未通过，请重新上传。', 422);
    return { offset: result, complete: result === size };
  }

  private *parts(world: string, hash: string) {
    for (const item of this.db.prepare('SELECT bytes FROM space_parts WHERE world=? AND hash=? ORDER BY offset').iterate(world, hash) as Iterable<{bytes: Buffer}>) yield item.bytes;
  }
  size(world: string, hash: string) {
    const file = this.find(world, hash);
    if (!file || file.offset !== file.size) throw new AppError('MISSING_UPLOAD', '原件尚未上传完成，请重新选择文件。', 409);
    return file.size;
  }
  attach(world: string, hash: string) {
    this.size(world, hash);
    this.db.prepare('UPDATE space_blobs SET attached=1 WHERE world=? AND hash=?').run(world, hash);
  }
  bytes(world: string, hash: string) {
    return Buffer.concat([...this.parts(world, hash)], this.size(world, hash));
  }
  page(world: string, hash: string, offset: number) {
    const total = this.size(world, hash);
    const bytes = this.db.prepare('SELECT bytes FROM space_parts WHERE world=? AND hash=? AND offset=?').pluck().get(world, hash, offset) as Buffer | undefined;
    if (!bytes) throw new AppError('INVALID_RANGE', '原件分块位置无效。', 422);
    return { offset, total, content: bytes.toString('base64') };
  }
}
