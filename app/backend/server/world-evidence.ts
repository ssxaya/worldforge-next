import { textHits } from './text-hits.ts';
import { textResourceKind } from '../../client/wiki.ts';
import type { WorldEvidence, WorldSource } from '../../contracts/world-agent.ts';
import { AppError } from '../core/errors.ts';
import type { WorkspaceRepository } from './workspace.ts';

export class WorldEvidenceReader {
  constructor(private workspace: WorkspaceRepository, readonly worldId: string) {}

  revision() { return this.workspace.queries.revision(); }

  sources(): WorldSource[] {
    this.workspace.queries.assertEditableWorld(this.worldId);
    return this.workspace.queries.ownedResources(this.worldId)
      .map(({ id, version }) => ({ resourceId: id, version }));
  }

  current(source: WorldSource) {
    this.workspace.queries.assertEditableWorld(this.worldId);
    const resource = this.workspace.queries.ownedResource(this.worldId, source.resourceId);
    if (!resource) throw new AppError('NOT_FOUND', '当前世界没有此资料。', 404);
    if (resource.version !== source.version) throw new AppError('VERSION_CONFLICT', '资料版本已改变，请重新引用当前版本。', 409);
    return resource;
  }

  private async text(source: WorldSource) {
    const resource = this.current(source);
    const saved = this.workspace.queries.resourceVersion(this.worldId, source.resourceId, source.version);
    if (!textResourceKind(resource.path,saved.mime) && !/\.(docx|pdf)$/i.test(resource.path)) return;
    try {
      const file = await this.workspace.index.ensure({ worldId:this.worldId, ...source });
      this.current(source);
      return { resource, file };
    } catch (error) {
      if (error instanceof AppError && error.code === 'MODEL_SOURCE_FORMAT') return;
      throw error;
    }
  }

  private evidence(source: WorldSource, resource: ReturnType<WorldEvidenceReader['current']>, excerpt: string, start: number): WorldEvidence {
    const objectId = resource.space === false ? this.workspace.queries.resourceBodyOwner(this.worldId, resource.id) : undefined;
    return { resourceId: source.resourceId, version: source.version, worldId: this.worldId, path: resource.path, excerpt, start, end: start + excerpt.length,
      ...(objectId ? { objectId } : {}) };
  }

  async *occurrences(source: WorldSource, query: string, mode: 'all'|'link'|'mention',
    range: { start:number; end:number } | undefined, signal:AbortSignal) {
    const ready = await this.text(source);
    if (!ready) { yield null; return; }
    const {resource,file} = ready;
    const end = Math.min(range?.end ?? file.size,file.size);
    const first = range?.start ?? 0;
    // Markdown needs a complete parse for code fences. Report skipped material
    // instead of classifying a fragment of a large file as a verified backlink.
    if (mode !== 'all' && end-first > 512_000) { yield null; return; }
    const size = mode === 'all' ? 65536 : end-first || 1;
    for (let start=first; start<end; start+=size) {
      signal.throwIfAborted();
      const text = this.workspace.index.read(file,start,Math.min(end,start+size+query.length));
      let skipped=false;
      for (const hit of textHits(text,query,mode,()=>{ skipped=true; })) {
        if (hit.start >= size) break;
        if (hit.end-hit.start > 1500) { yield null; continue; }
        yield this.evidence(source,resource,text.slice(hit.start,hit.end),start+hit.start);
      }
      if (skipped) yield null;
    }
  }

  async search(source: WorldSource, query: string, range?: { start: number; end: number }) {
    const ready = await this.text(source);
    if (!ready) return;
    const { resource,file } = ready;
    const end = Math.min(range?.end ?? file.size,file.size);
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
    for (let at=range?.start ?? 0; at<end; at+=65536) {
      const match = pattern.exec(this.workspace.index.read(file,at,Math.min(at+65536+query.length,end)));
      if (!match) continue;
      const index = at+match.index;
      const start = Math.max(range?.start ?? 0,index-80);
      return this.evidence(source, resource, this.workspace.index.read(file,start,Math.min(end,index+match[0].length+180)), start);
    }
  }

  async readWindow(source: WorldSource, start: number, length: number) {
    const ready = await this.text(source);
    if (!ready) return;
    const excerpt = this.workspace.index.read(ready.file,start,start+length);
    return excerpt ? { item:this.evidence(source,ready.resource,excerpt,start), size:ready.file.size } : undefined;
  }

  async read(source: WorldSource, start: number, length: number) {
    return (await this.readWindow(source,start,length))?.item;
  }
}
