import { resourceText, textResourceKind } from '../../client/wiki.ts';
import type { WorldEvidence, WorldSource } from '../../contracts/world-agent.ts';
import { AppError } from '../core/errors.ts';
import type { WorkspaceRepository } from './workspace.ts';

export class WorldEvidenceReader {
  constructor(private workspace: WorkspaceRepository, readonly worldId: string) {}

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

  private text(source: WorldSource) {
    const resource = this.current(source);
    const saved = this.workspace.queries.resourceVersion(this.worldId, source.resourceId, source.version);
    if (!textResourceKind(resource.path, saved.mime)) return { resource, text: '' };
    return { resource, text: resourceText({ revision: 0, worlds: [], definitions: [], objects: [], resources: [resource], resourceVersions: [saved] }, source.resourceId, source.version) };
  }

  private evidence(source: WorldSource, resource: ReturnType<WorldEvidenceReader['current']>, excerpt: string, start: number): WorldEvidence {
    const objectId = resource.space === false ? this.workspace.queries.resourceBodyOwner(this.worldId, resource.id) : undefined;
    return { resourceId: source.resourceId, version: source.version, worldId: this.worldId, path: resource.path, excerpt, start, end: start + excerpt.length,
      ...(objectId ? { objectId } : {}) };
  }

  search(source: WorldSource, query: string, range?: { start: number; end: number }) {
    const { resource, text } = this.text(source);
    const match = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu').exec(text.slice(range?.start ?? 0, range?.end));
    if (!match) return;
    const index = (range?.start ?? 0) + match.index;
    const start = Math.max(range?.start ?? 0, index - 80);
    return this.evidence(source, resource, text.slice(start, Math.min(range?.end ?? text.length, index + match[0].length + 180)), start);
  }

  read(source: WorldSource, start: number, length: number) {
    const { resource, text } = this.text(source);
    const excerpt = text.slice(start, start + length);
    return excerpt ? this.evidence(source, resource, excerpt, start) : undefined;
  }
}
