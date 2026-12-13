import type Database from 'better-sqlite3';
import { tool, type Model } from '@openai/agents-core';
import { z } from 'zod';
import { AppError } from '../core/errors.ts';
import type { WorkspaceRepository } from './workspace.ts';
import type { CreationConversation } from '../../contracts/creation-chat.ts';
import { SpaceVector, type Scope, type Hit } from './space-vector.ts';
import { CitationMismatch } from './creation-batches.ts';
import { extractBatches } from './space-batches.ts';

const number = z.int().nonnegative();
const keyword = z.string().trim().min(1).max(100);
const key = (file: { hash: string; format: string }) => file.hash + file.format;
const label = ({ sourceIndex, path, version, start, end }: Scope) => ({ sourceIndex, path, version, start, end });
export const readsPerTurn = 4;
export class SpaceReading {
  private reads = 0;
  beginTurn() {
    this.charge();
    this.reads = 0;
  }
  private files: Scope[] = [];
  private byHash = new Map<string, Scope[]>();
  private vector?: SpaceVector;
  private index;
  private used: number;
  private limit: number;
  result?: Awaited<ReturnType<typeof extractBatches>>;
  constructor(private db: Database.Database, private workspace: WorkspaceRepository, private id: string,
    private request: CreationConversation, private signal: AbortSignal, private guard: () => void, private progress: (step: string) => void) {
    this.index = workspace.index;
    this.limit = Number(db.prepare('SELECT allowance FROM space_budget WHERE task=?').pluck().get(id) ?? request.materials?.budget ?? 30);
    this.used = Number(db.prepare('SELECT used FROM space_budget WHERE task=?').pluck().get(id) ?? 0);
    if (request.materials?.embeddings) this.vector = new SpaceVector(db,request.materials.embeddings,signal,this.charge);
  }
  check = () => {
    this.guard();
    this.workspace.queries.assertEditableWorld(this.request.worldId);
    const current = new Map(this.workspace.queries.ownedResources(this.request.worldId).map(row => [row.id,row]));
    for (const [i,q] of this.request.quotes.entries()) {
      const row = current.get(q.resourceId);
      if (!row || row.version !== q.version || this.files[i] && row.path !== this.files[i]!.path)
        throw new AppError('VERSION_CONFLICT','所选资料版本已改变，请按最新版本重新选择。',409);
    }
  };
  charge = () => {
    this.check();
    if (this.used >= this.limit) throw new AppError('MATERIAL_BUDGET','已用完本次 ' + this.limit + ' 次调用。可调整额度后继续原任务。',429);
    this.db.prepare('INSERT OR REPLACE INTO space_budget VALUES (?,?,?)').run(this.id,++this.used,this.limit);
  };
  async prepareIndex() {
    this.check();
    const failures: string[] = [];
    const quotes = this.request.quotes;
    for (const [sourceIndex,q] of quotes.entries()) {
      this.signal.throwIfAborted();
      if (sourceIndex % 200 === 0) {
        if (sourceIndex) this.check();
        this.progress('本机建立空间索引 · ' + (sourceIndex+1) + '/' + quotes.length + ' 份');
      }
      try {
        const source = await this.index.ensure(q);
        const start = q.start ?? 0, end = q.end ?? source.size;
        if (end > source.size || end <= start) throw new AppError('MODEL_SOURCE_RANGE', source.path + ' 选段越界。',422);
        const file = { ...source, version: q.version, sourceIndex, start, end };
        this.files[sourceIndex] = file;
        const group = this.byHash.get(key(file)) ?? [];
        group.push(file);
        this.byHash.set(key(file),group);
      } catch (error) {
        if (!(error instanceof AppError && error.code === 'MODEL_SOURCE_FORMAT')) throw error;
        failures.push(error.message);
      }
    }
    this.check();
    if (failures.length) throw new AppError('MODEL_SOURCE_FORMAT', '有 ' + failures.length + ' 份材料无法解析，请取消勾选或替换后再试。' + failures.slice(0,20).join(' '),422);
  }
  async prepare(model: Model) {
    await this.prepareIndex();
    if (this.vector) {
      this.progress('准备所选全文的语义索引');
      await this.vector.build(this.index,this.files);
    }
    if (this.request.materials?.mode === 'complete') {
      this.result = await extractBatches(this.db,this.index,this.id,this.files,model,this.signal,this.check,this.charge,
        step => this.progress(step + ' · 调用 ' + this.used + '/' + this.limit));
    }
    this.progress('已索引 ' + this.request.quotes.length + ' 份 · 正在构思');
  }
  private file(i: number) {
    const file = this.files[i];
    if (!file) throw new Error('请使用目录中的 sourceIndex。');
    return file;
  }
  private excerpt(file: Scope, start: number, end: number) {
    start = Math.max(file.start,start);
    end = Math.min(file.end,end);
    if (end <= start) throw new Error('请选择允许的正文区间。');
    return { ...label(file),start,end,text:this.index.read(file,start,end) };
  }
  private summary(file: Scope) {
    return { ...label(file), text: !file.start && file.end === file.size ? file.summary :
      this.index.read(file,file.start,Math.min(file.start+480,file.end)) };
  }
  // Old compose clients sent plain text references without an import mode.
  // Keep their resumable manuscript notes, sourcing the exact selection from the same index.
  legacySelections() {
    if (this.request.materials || this.files.length > 12 || this.files.some(f=>f.format!=='text') ||
        this.files.reduce((size,f)=>size+f.end-f.start,0)>1_000_000) return;
    return this.files.map(f=>this.excerpt(f,f.start,f.end));
  }
  overview<T>(base: T) {
    const folders = new Map<string,number>();
    for (const f of this.files) {
      const path = f.path.split('/').slice(0,-1).join('/');
      folders.set(path,(folders.get(path) ?? 0)+1);
    }
    return { ...base, fileCount:this.files.length, folders: [...folders].slice(0,30), extraction:this.result,
      quotes:this.files.slice(0,16).map(f => this.summary(f)) };
  }
  locate(i: number, excerpt: string, hint?: number) {
    const file = this.file(i);
    if (hint !== undefined && hint >= file.start && hint+excerpt.length <= file.end && this.index.read(file,hint,hint+excerpt.length) === excerpt) return hint;
    for (let at=file.start;at<file.end;at+=65536) {
      const offset = this.index.read(file,at,Math.min(file.end,at+65536+excerpt.length)).indexOf(excerpt);
      if (offset >= 0) return at + offset;
    }
    throw new CitationMismatch('请引用获准范围内可核对的原句。');
  }
  private hits(query: string, exact: boolean) {
    const hits: Hit[] = [];
    for (const section of this.index.matches(this.request.worldId,query)) {
      for (const file of this.byHash.get(key(section)) ?? []) {
        const start = Math.max(file.start,section.start), end = Math.min(file.end, section.start+section.body.length);
        if (end <= start) continue;
        const text = this.index.read(file,start,Math.min(file.end,end+query.length));
        if (exact && !text.includes(query) || !exact && (file.start || file.end !== file.size) && !text.toLowerCase().includes(query.toLowerCase())) continue;
        hits.push({ file, section });
        if (hits.length === 8) return hits;
      }
    }
    return hits;
  }
  private render(hits: Hit[], query: string) {
    return hits.map(({ file,section }) => {
      const start = Math.max(file.start,section.start);
      const text = this.index.read(file,start,Math.min(section.start+section.body.length+query.length,file.end));
      const at = start + Math.max(0,text.indexOf(query));
      return this.excerpt(file,at-120,at+400);
    });
  }
  tools() {
    return [
      tool({ name:'list_files',description:'List authorized files by path substring, 30 per page. Empty filter lists all. Offset starts at zero.',
        parameters:z.object({filter:z.string().max(500),offset:number}),execute:({filter,offset}) => {
          this.check();
          const files = this.files.filter(f => f.path.includes(filter));
          return { total:files.length, files:files.slice(offset,offset+30).map(label) };
        }}),
      tool({ name:'search_files',description:'Search authorized paragraphs by subject or keywords.',
        parameters:z.object({query:keyword}),execute:async ({query}) => {
          this.check();
          this.progress('正在检索已授权资料');
          const hits = this.hits(query,false);
          if (this.vector) hits.push(...await this.vector.nearest(this.files,query));
          this.check();
          return this.render(hits,query);
        }}),
      tool({ name:'find_references',description:'Find literal names or quotations with source coordinates.',
        parameters:z.object({query:keyword}),execute:({query}) => { this.check(); return this.render(this.hits(query,true),query); }}),
      tool({ name:'read_file',description:'Read a passage by absolute UTF-16 offset in one authorized file.',
        parameters:z.object({sourceIndex:number,start:number,length:z.int().min(1).max(6000)}),
        execute:({sourceIndex,start,length}) => { this.check(); this.progress('正在读取资料片段'); return this.excerpt(this.file(sourceIndex),start,start+length); }}),
      tool({ name:'read_context',description:'Read surrounding text at a source coordinate.',
        parameters:z.object({sourceIndex:number,offset:number}),execute:({sourceIndex,offset}) => {
          this.check(); return this.excerpt(this.file(sourceIndex),offset-1600,offset+1600);
        }}),
      tool({ name:'get_summary',description:'Return headings and opening excerpts from one authorized source.',
        parameters:z.object({sourceIndex:number}),execute:({sourceIndex}) => { this.check(); return this.summary(this.file(sourceIndex)); }}),
    ].map(read => ({
      ...read,
      // Runner retains each call ID and sends a paired result even for deferred reads.
      invoke: (...args: Parameters<typeof read.invoke>) => {
        if (++this.reads > readsPerTurn) return Promise.resolve('本轮最多读取 '+readsPerTurn+' 份资料或片段，本项未执行，请下一轮重新请求。');
        return read.invoke(...args);
      },
    }));
  }
}
