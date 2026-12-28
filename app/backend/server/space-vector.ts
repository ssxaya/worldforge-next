import OpenAI from 'openai';
import { countUsage } from './agent-log.ts';
import type Database from 'better-sqlite3';
import { AppError } from '../core/errors.ts';
import type { SpaceIndex, Source, Section } from './space-index.ts';

export function vectorService() {
  const { WORLDFORGE_EMBEDDING_URL: url, WORLDFORGE_EMBEDDING_MODEL: model, WORLDFORGE_EMBEDDING_KEY: key } = process.env;
  if (!url || !model || !key) return;
  try {
    const endpoint = new URL(url);
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
        endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname))) return;
    return { label: endpoint.href + ' · ' + model, url, model, key };
  } catch { return; }
}

export type Scope = Source & { sourceIndex: number; version: number; start: number; end: number };
export type Hit = { file: Scope; section: Section };

export class SpaceVector {
  private service = vectorService();
  constructor(private db: Database.Database, private label: string, private signal: AbortSignal, private charge: () => void) {
    if (!this.service || this.service.label !== label) throw new AppError('MODEL_CHANGED', '向量服务已变化，请重新确认。', 409);
  }
  private async embed(input: string[]) {
    const { url, model, key } = this.service!;
    const client = new OpenAI({ apiKey: key, baseURL: url, timeout: 60000, maxRetries: 0, fetchOptions: { redirect: 'error' } });
    this.charge();
    countUsage({vectorAttempts:1});
    try {
      const result = await client.embeddings.create({ model, input, encoding_format: 'float' }, { signal: this.signal });
      if (result.data.length !== input.length) throw new Error();
      return result.data.sort((a,b) => a.index - b.index).map(({ embedding, index }, i) => {
        const length = Math.sqrt(embedding.reduce((n,x) => n+x*x,0));
        if (index !== i || !Number.isFinite(length) || !length || embedding.length > 8192) throw new Error();
        return Float32Array.from(embedding, x => x/length);
      });
    } catch { throw new AppError('MODEL_EMBED', '向量服务没有返回有效结果。已保存进度，可以继续。', 502); }
  }
  async build(index: SpaceIndex, files: Scope[]) {
    const exists = this.db.prepare('SELECT 1 FROM space_vectors WHERE section=? AND model=?');
    const save = this.db.prepare('INSERT OR REPLACE INTO space_vectors VALUES (?,?,?)');
    const batch = new Map<number,string>();
    const flush = async () => {
      const vectors = await this.embed([...batch.values()]);
      this.signal.throwIfAborted();
      this.db.transaction(() => [...batch.keys()].forEach((id,i) => save.run(id,this.label,Buffer.from(vectors[i]!.buffer))))();
      batch.clear();
    };
    for (const file of files) {
      if (file.start || file.end !== file.size) continue;
      for (let at = 0; at < file.size; at += 65536) {
        for (const row of index.sections(file,at,Math.min(at+65536,file.size))) {
          if (row.start < at || exists.get(row.id,this.label)) continue;
          batch.set(row.id,row.body);
          if (batch.size >= 16) await flush();
        }
      }
    }
    if (batch.size) await flush();
  }
  async nearest(files: Scope[], query: string) {
    const [q] = await this.embed([query]);
    const results: (Hit & { score: number })[] = [];
    const rows = this.db.prepare('SELECT s.id,s.start,s.heading,s.body,v.vector FROM space_sections s JOIN space_vectors v ON s.id=v.section WHERE s.world=? AND s.hash=? AND s.format=? AND v.model=?');
    for (const file of files) {
      if (file.start || file.end !== file.size) continue;
      for (const row of rows.iterate(file.world,file.hash,file.format,this.label) as Iterable<Section & {vector:Buffer}>) {
        if (row.vector.byteLength !== q!.byteLength) continue;
        let score = 0;
        for (let i=0;i<q!.length;i++) score += q![i]! * row.vector.readFloatLE(i*4);
        if (results.length === 5 && results[4]!.score >= score) continue;
        results.push({ file, section: row, score });
        results.sort((a,b) => b.score-a.score);
        if (results.length > 5) results.pop();
      }
    }
    return results;
  }
}
