import { z } from 'zod';
import type { AgentTask, CollaborationView } from '../../contracts/collaboration.ts';
import type { Activity, ContentObject, Difference, Origin, WorkspaceState } from '../../contracts/workspace.ts';
import { AppError } from '../core/errors.ts';
import { objectVersion } from '../core/model.ts';
import type { WorkspaceRepository } from './workspace.ts';

export const activityQuery = z.strictObject({
  worldId: z.uuid(), operationId: z.uuid().optional(), sessionId: z.uuid().optional(),
  taskId: z.uuid().optional(), batch: z.int().nonnegative().optional(),
});
export const originSchema = z.object({
  worldId: z.uuid().optional(), sessionId: z.uuid().optional(), proposalId: z.uuid().optional(),
  batch: z.int().optional(), candidateVersion: z.uuid().optional(), resolution: z.array(z.string()).optional(),
  sources: z.array(z.object({ kind: z.enum(['resource','object','definition','field']), id: z.string(),
    objectId: z.uuid().optional(), version: z.int().optional(), start: z.int().optional(), end: z.int().optional(), usage: z.enum(['citation','read']) })).optional(),
});

export function taskOrigin(task: AgentTask, state: WorkspaceState): Origin {
  const draft = task.conversation;
  const structure = draft?.reply?.structure;
  const cited = new Set([...structure?.entries ?? [], ...structure?.relations ?? []].flatMap(item =>
    item.basis?.kind === 'source' && item.basis.sourceIndex !== undefined
      ? [draft?.quotes[item.basis.sourceIndex]?.resourceId] : []));
  const versions = new Map(state.resources.map(r => [r.id, r.version]));
  for (const o of state.objects) versions.set(o.id, objectVersion(o));
  for (const d of state.definitions) versions.set(d.id, d.version);
  for (const q of draft?.quotes ?? []) versions.set(q.resourceId, q.version);
  return { resolution:task.resolution, sessionId: task.sessionId, proposalId: task.wikiEdit?.proposalId ?? task.adoption?.proposalId, batch: task.adoption?.batch,
    candidateVersion: task.adoption?.versionId,
    sources: task.wikiEdit?.ranges ? task.reads.flatMap<NonNullable<Origin['sources']>[number]>(t => {
      const ranges = task.wikiEdit!.ranges!.filter(r => t.kind === 'resource' && r.resourceId === t.id);
      return ranges.length ? ranges.map(({version, start, end, cited}) => ({ ...t, version, start, end, usage: cited ? 'citation' as const : 'read' as const }))
        : [{ ...t, version: versions.get(t.objectId ?? t.id), usage: 'read' as const }];
    }) : task.reads.map(t => ({ ...t, version: versions.get(t.objectId ?? t.id),
      usage: task.wikiEdit?.sourceIds.includes(t.id) || cited.has(t.id) || task.checkEdit && t.kind === 'resource' ? 'citation' : 'read' })) };
}

export function belongs(change: Difference, worldId: string) {
  const row = (change.after ?? change.before) as { worldId?: string; scope?: string };
  return change.collection === 'worlds' ? change.id === worldId : (row.worldId ?? row.scope) === worldId;
}

export function activity(workspace: WorkspaceRepository, view: CollaborationView, input: unknown): Activity {
  const q = activityQuery.parse(input);
  workspace.queries.assertEditableWorld(q.worldId);
  const protectedTargets = view.protections.filter(p => p.enabled).map(p => p.target);
  const hidden = new Set(protectedTargets.map(t => t.objectId ?? t.id));
  const matches = (change: Difference) => belongs(change, q.worldId) &&
    !(change.collection === 'objects' && [change.before, change.after].some(value =>
      value && Object.keys((value as ContentObject).fields).some(key => hidden.has(key))));
  const history = workspace.history();
  const visible = new Set<string>();
  for (const record of history) for (const change of record.changes) {
    if (!belongs(change, q.worldId)) continue;
    if (!matches(change)) hidden.add(change.id);
    else visible.add(change.id);
  }
  const refs = workspace.references();
  for (const ref of refs) if (hidden.has(ref.ownerId) && ref.kind === 'resource') hidden.add(ref.targetId);
  const allowed = (id: string) => visible.has(id) && !hidden.has(id);
  const records = history.flatMap(record => {
    if (q.operationId && record.operationId !== q.operationId || q.sessionId && record.sessionId !== q.sessionId ||
        q.taskId && record.taskId !== q.taskId || q.batch !== undefined && record.batch !== q.batch) return [];
    const changes = record.changes.filter(c => allowed(c.id) && matches(c));
    if (!changes.length) return [];
    const sources = record.sources?.filter(t => allowed(t.objectId ?? t.id) && !hidden.has(t.id));
    return [{ ...record, worldId: record.worldId === q.worldId ? q.worldId : undefined, changes, sources }];
  });
  if (!records.length && (q.taskId || q.operationId || q.sessionId || q.batch !== undefined))
    throw new AppError('NOT_FOUND', '本世界没有可查看的匹配记录。', 404);
  const touched = new Set(records.flatMap(r => r.changes.map(c => c.id)));
  return { records, dependencies: refs.filter(r => touched.has(r.targetId) && allowed(r.ownerId) && !hidden.has(r.fieldId)) };
}
