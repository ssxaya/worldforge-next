import type Database from 'better-sqlite3';
import { Worker } from 'node:worker_threads';
import { setImmediate as tick } from 'node:timers/promises';
import type { MaterialRead, MaterialRef } from '../../contracts/space-materials.ts';
import { AppError } from '../core/errors.ts';
import type { WorkspaceRepository } from './workspace.ts';

export type Source = { world: string; hash: string; format: string; path: string; size: number; summary: string };
export type Section = { id: number; start: number; heading: string; body: string };
function tokens(text: string) {
  const words = text.toLowerCase().match(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu) ?? [];
  const terms = new Set<string>();
  for (const word of words) {
    if (/^\p{Script=Han}/u.test(word)) {
      const chars = Array.from(word);
      for (let i = 0; i < chars.length; i++) {
        terms.add(chars[i]!);
        if (i) terms.add(chars[i - 1]! + chars[i]!);
      }
    } else terms.add(word.slice(0, 80));
  }
  return [...terms];
}

function parseDocument(bytes: Buffer, format: string) {
  return new Promise<string>((resolve, reject) => {
    const parser = new Worker(new URL(import.meta.url.endsWith('.ts') ? './space-parser.ts' : './space-parser.js', import.meta.url),
      { workerData: { bytes, format }, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    const timer = setTimeout(() => { void parser.terminate(); reject(new Error('timeout')); }, 120000);
    parser.once('message', text => { clearTimeout(timer); resolve(text); void parser.terminate(); });
    parser.once('error', reject);
    parser.once('exit', () => { clearTimeout(timer); reject(new Error('exited')); });
  });
}

export class SpaceIndex {
  // Bound peak memory even when multiple previews and tasks request different originals.
  private latest: Promise<void> = Promise.resolve();
  private loading = new Map<string, Promise<Source>>();
  constructor(private db: Database.Database, private workspace: WorkspaceRepository) {}

  async ensure(ref: MaterialRef): Promise<Source> {
    return this.indexSource(ref,false);
  }

  private async indexSource(ref:MaterialRef, historical:boolean): Promise<Source> {
    const { worldId: world, resourceId: id, version } = ref;
    const queries = this.workspace.queries;
    const path = historical ? queries.versionPath(world,id,version) : queries.resourcePath(world, id);
    if (!path) throw new AppError('NOT_FOUND', '原件已移除。', 404);
    const saved = queries.resourceVersion(world, id, version);
    const { hash } = saved;
    const format = saved.mime === 'application/pdf' || /\.pdf$/i.test(path) ? 'pdf' :
      saved.mime.includes('wordprocessingml') || /\.docx$/i.test(path) ? 'docx' : 'text';
    if (format === 'text' && !saved.mime.startsWith('text/') && !/\.(txt|md|markdown)$/i.test(path)) {
      throw new AppError('MODEL_SOURCE_FORMAT', path + ' 暂不支持文字解析。', 422);
    }
    const row = this.db.prepare('SELECT size,summary FROM space_text WHERE world=? AND hash=? AND format=?').get(world, hash, format) as Pick<Source,'size'|'summary'> | undefined;
    if (row) return { ...row, world, hash, format, path };
    const key = world + hash + format;
    const pending = this.loading.get(key);
    if (pending) return { ...await pending, path };
    const job = this.latest.then(() => this.build({ world, hash, format, path, size: 0, summary: '' }, () =>
      saved.chunked ? this.workspace.blobs.bytes(world, hash) : Buffer.from(saved.content, 'base64')));
    this.latest = job.then(() => {},() => {});
    this.loading.set(key, job);
    try { return await job; } finally { this.loading.delete(key); }
  }

  private async build(source: Source, original: () => Buffer) {
    const { world, hash, format, path } = source;
    let text: string;
    try {
      const bytes = original();
      if (format === 'text') {
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { text = new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
      } else text = await parseDocument(bytes, format);
    } catch { throw new AppError('MODEL_SOURCE_FORMAT', path + ' 无法解析，请检查编码、文件格式或文档密码。原件仍在空间。', 422); }
    if (!text.trim() || text.includes('\0') || text.length > 100_000_000) {
      throw new AppError('MODEL_SOURCE_FORMAT', path + ' 没有可用文字或解压后过大。扫描件请先识别文字。', 422);
    }
    const insert = this.db.prepare('INSERT OR IGNORE INTO space_sections(world,hash,format,start,body,heading) VALUES (?,?,?,?,?,?)');
    const terms = this.db.prepare('INSERT INTO space_terms(rowid,terms) VALUES (?,?)');
    let start = 0, heading = '';
    const headers = new Set<string>();
    // Incomplete builds can be resumed by the next request. Only space_text signals completion.
    while (start < text.length) {
      this.db.transaction(() => {
        for (let n = 0; n < 24 && start < text.length; n++) {
          let end = Math.min(start + 2048, text.length);
          if (end < text.length) {
            const cut = start + text.slice(start, end).lastIndexOf('\n');
            if (cut > start + 1200) end = cut + 1;
            if (/[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
          }
          const body = text.slice(start, end);
          for (const match of body.matchAll(/^(?:#{1,6}\s+|第[零一二三四五六七八九十百千\d]+[章节卷])[^\n]{0,80}/gm)) {
            heading = match[0].trim();
            if (headers.size < 12) headers.add(heading);
          }
          const row = insert.run(world, hash, format, start, body, heading);
          if (row.changes) terms.run(row.lastInsertRowid, tokens(heading + ' ' + body).join(' '));
          start = end;
        }
      })();
      await tick();
    }
    const summary = (Array.from(headers).join(' · ').slice(0, 320) + '\n' + text.slice(0, 320)).trim();
    this.db.prepare('INSERT OR REPLACE INTO space_text VALUES (?,?,?,?,?)').run(world, hash, format, text.length, summary);
    return { ...source, size: text.length, summary };
  }

  sections(source: Source, start: number, end: number) {
    return this.db.prepare('SELECT id,start,body,heading FROM space_sections WHERE world=? AND hash=? AND format=? AND start>=? AND start<? ORDER BY start')
      .all(source.world, source.hash, source.format, Math.max(0, start - 2048), end) as Section[];
  }
  read(source: Source, start: number, end: number) {
    return this.sections(source, start, end).map(row => row.body.slice(Math.max(0, start - row.start), end - row.start)).join('');
  }
  async page(input: MaterialRead) {
    const { worldId, resourceId, version, offset } = input;
    const saved = this.workspace.queries.resourceVersion(worldId, resourceId, version);
    if (input.format === 'original') {
      if (!saved.chunked) throw new AppError('INVALID_RANGE', '请通过普通版本接口读取原件。', 422);
      return this.workspace.blobs.page(worldId, saved.hash, offset);
    }
    const source = await this.indexSource(input,true);
    return { offset, total: source.size, content: this.read(source, offset, offset + 24000) };
  }

  async find(ref: MaterialRef, query: string) {
    let file: Source;
    try { file = await this.ensure(ref); }
    catch (error) {
      if (error instanceof AppError && ['MODEL_SOURCE_FORMAT','NOT_FOUND'].includes(error.code)) return null;
      throw error;
    }
    const needle = query.toLowerCase();
    for (let offset = 0; offset < file.size; offset += 65536) {
      const text = this.read(file,offset,offset+65536+query.length);
      const pos = text.toLowerCase().indexOf(needle);
      if (pos >= 0) return {start:offset+pos,end:offset+pos+query.length,excerpt:this.read(file,Math.max(0,offset+pos-36),offset+pos+query.length+64)};
      if (offset % 1048576 === 0) await tick();
    }
  }

  *matches(world: string, query: string) {
    const words = tokens(query).filter(t => t.length > 1 || query.length === 1).slice(0,16);
    if (!words.length) return;
    const sql = 'SELECT s.id,s.hash,s.format,s.start,s.body,s.heading FROM space_terms JOIN space_sections s ON s.id=space_terms.rowid ' +
      'WHERE s.world=? AND space_terms MATCH ? ORDER BY rank';
    yield* this.db.prepare(sql).iterate(world,words.map(w => '"' + w + '"').join(' OR ')) as Iterable<Section & { hash: string; format: string }>;
  }
}
