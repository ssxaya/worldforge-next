import { promptText } from './prompts.ts';
import { readVersion } from './read-version.ts';
import type Database from 'better-sqlite3';
import type { Model } from '@openai/agents-core';
import { spaceTools } from './space-tools.ts';
import { AppError } from '../core/errors.ts';
import type { WorkspaceRepository } from './workspace.ts';
import type { CreationConversation } from '../../contracts/creation-chat.ts';
import { SpaceVector, type Scope, type Hit } from './space-vector.ts';
import { CitationMismatch } from './creation-batches.ts';
import { extractBatches } from './space-batches.ts';

const key = (file: { hash: string; format: string }) => file.hash + file.format;
type Selection = Scope & { resourceId: string };
const label = ({ resourceId, sourceIndex, path, version, start, end }: Selection) =>
  ({ resourceId, sourceIndex, path, version, start, end });
export const readsPerTurn = 4;
export class SpaceReading {
  private reads = 0;
  beginTurn() {
    this.charge();
    this.reads = 0;
  }
  private files: Selection[] = [];
  private byHash = new Map<string, Selection[]>();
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
    this.signal.throwIfAborted();
    this.guard();
    this.workspace.queries.assertEditableWorld(this.request.worldId);
    const current = new Map(this.workspace.queries.ownedResources(this.request.worldId).map(row => [row.id,row]));
    for (const [i,q] of this.request.quotes.entries()) {
      const row = current.get(q.resourceId);
      if (q.worldId !== this.request.worldId || !row || row.version !== q.version || this.files[i] && row.path !== this.files[i]!.path)
        throw new AppError('VERSION_CONFLICT','所选资料版本已改变，请按最新版本重新选择。',409);
    }
  };
  charge = () => {
    this.check();
    if (this.used >= this.limit) throw new AppError('MATERIAL_BUDGET','已用完累计 ' + this.limit + ' 次调用。可调整额度后继续原任务。',429);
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
        const file = { ...source, resourceId: q.resourceId, version: q.version, sourceIndex, start, end };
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
  async prepare(model: Model, published?: (count:number, entries:number, relations:number) => void) {
    await this.prepareIndex();
    if (this.vector) {
      this.progress('准备所选全文的语义索引');
      await this.vector.build(this.index,this.files);
    }
    if (this.request.materials?.mode === 'complete') {
      this.result = await extractBatches(this.db,this.index,this.id,this.files,model,this.signal,this.check,this.charge,
        step => this.progress(step + ' · 调用 ' + this.used + '/' + this.limit), published);
    }
    this.progress('已索引 ' + this.request.quotes.length + ' 份 · 正在构思');
  }
  private file(i: number) {
    const file = this.files[i];
    if (!file) throw new Error(promptText('creation.validation','reading94_0'));
    return file;
  }
  private excerpt(file: Selection, start: number, end: number) {
    start = Math.max(file.start,start);
    end = Math.min(file.end,end);
    if (end <= start) throw new Error(promptText('creation.validation','reading100_0'));
    return { ...label(file),start,end,text:this.index.read(file,start,end) };
  }
  private summary(file: Selection) {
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
    throw new CitationMismatch(promptText('creation.validation','reading130_0'));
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
    return hits.map(({ file: hit,section }) => {
      const file = this.file(hit.sourceIndex);
      const start = Math.max(file.start,section.start);
      const text = this.index.read(file,start,Math.min(section.start+section.body.length+query.length,file.end));
      const at = start + Math.max(0,text.indexOf(query));
      return this.excerpt(file,at-120,at+400);
    });
  }
  private passage(file: Selection, start: number, length: number) {
    this.progress('正在读取资料片段');
    return this.excerpt(file, start, start + length);
  }
  tools() {
    const shared = this.files.length ? [readVersion(({ resourceId, version, start, length }) => {
      // Resolve exactly one approved interval. Never bridge a gap between selections.
      const file = this.files.find(f => f.resourceId === resourceId && f.version === version && f.start <= start && start < f.end);
      if (!file) return;
      const { text, ...position } = this.passage(file, start, length);
      return { ...position, worldId: this.request.worldId, excerpt: text };
    })] : [];
    return [...spaceTools({
      list: (filter, offset) => {
        const files = this.files.filter(f => f.path.includes(filter));
        return { total: files.length, files: files.slice(offset, offset + 30).map(label) };
      },
      search: async query => {
        this.progress('正在检索已授权资料');
        const hits = this.hits(query, false);
        if (this.vector) hits.push(...await this.vector.nearest(this.files, query));
        this.check();
        return this.render(hits, query);
      },
      references: query => this.render(this.hits(query, true), query),
      read: (i, start, length) => this.passage(this.file(i), start, length),
      context: (i, offset) => this.excerpt(this.file(i), offset - 1600, offset + 1600),
      summary: i => this.summary(this.file(i)),
    }), ...shared].map(read => ({
      ...read,
      // Runner retains each call ID and sends a paired result even for deferred reads.
      invoke: async (...args: Parameters<typeof read.invoke>) => {
        this.check();
        if (++this.reads > readsPerTurn) return Promise.resolve(promptText('creation.tools','limit',{readsPerTurn}));
        const result = await read.invoke(...args);
        this.check();
        return result;
      },
    }));
  }
}
