import { promptText } from './prompts.ts';
import { z } from 'zod';
import { bodyRefs, isFolder, kindOf, resourceText, saveEntry, titleOf } from '../../client/wiki.ts';
import { reviseText } from '../../contracts/wiki-revision.ts';
import type { AgentTask, Target } from '../../contracts/collaboration.ts';
import type { WorkspaceState } from '../../contracts/workspace.ts';
import type { WikiRevision, WorldEvidence } from '../../contracts/world-agent.ts';
import { AppError } from '../core/errors.ts';
import type { WorkspaceRepository } from './workspace.ts';

export const revisionInput = z.strictObject({
  targetId: z.uuid(), resourceId: z.uuid(), version: z.int().positive(),
  changes: z.array(z.strictObject({
    before: z.string().max(300), original: z.string().max(1500), after: z.string().max(300), replacement: z.string().max(4000),
    reason: z.string().trim().min(1).max(600), basis: z.enum(['source','user','inference','creation']),
    sources: z.array(z.strictObject({resourceId: z.uuid(), version: z.int().positive(), start: z.int().nonnegative(), end: z.int().positive()})).max(12),
  })).min(1).max(20),
});
function stale(): never { throw new AppError('VERSION_CONFLICT', '正文、归属或依据已变化，请核对最新内容后重新提议。', 409); }
function invalid(message: string): never { throw new AppError('MODEL_INVALID', message, 422); }

function body(repo: WorkspaceRepository, state: WorkspaceState, world: string, input: Pick<WikiRevision,'targetId'|'resourceId'|'version'>) {
  const row = state.objects.find(o => o.id === input.targetId && o.worldId === world);
  if (!row || kindOf(row) !== 'entry' || isFolder(state,row)) stale();
  const refs = bodyRefs(state,row), ref = refs[0];
  const file = state.resources.find(r => r.id === input.resourceId && r.worldId === world);
  if (!file || file.space !== false || !/\.md$/i.test(file.path) || file.version !== input.version ||
    !ref || refs.length !== 1 || ref.resource !== file.id || ref.version !== file.version) stale();
  // Include owners in other worlds and non-body bindings of the same resource.
  const bindings = state.objects.flatMap(o => Object.entries(o.fields).flatMap(([field, values]) =>
    values.filter(v => v && typeof v === 'object' && 'resource' in v && v.resource === file.id).map(() => [o.id,field])));
  if (bindings.length !== 1 || bindings[0]?.[0] !== row.id || bindings[0]?.[1] !== ref.fieldId) stale();
  const saved = repo.queries.resourceVersion(world, file.id, ref.version);
  const text = resourceText({ ...state, resourceVersions:[saved] }, file.id, ref.version);
  if (!text.trim()) stale();
  return {row, ref, text};
}

export function proposeRevision(repo: WorkspaceRepository, state: WorkspaceState, worldId: string, task: AgentTask,
  input: z.infer<typeof revisionInput>, evidence: WorldEvidence[]): WikiRevision {
  const {row, text} = body(repo,state,worldId,input);
  const {resourceId, version, targetId} = input;
  const work = task.worldAgent;
  const range = work?.executor === 'agents-sdk-v1' ? work.request.sources.find(s => s.resourceId === resourceId && s.version === version)?.range : undefined;
  const scope = range ? text.slice(range.start,range.end) : text;
  const changes = input.changes.map(({before, original, after, replacement, basis, reason, sources}) => {
    if (basis === 'creation' && !['create','expand'].includes(task.policy?.contribution ?? '')) invalid(promptText('wiki.feedback','revision46'));
    const context = before + original + after;
    const match = scope.indexOf(context);
    if (!context || match === -1 || scope.indexOf(context,match+1) !== -1)
      invalid(promptText('wiki.feedback','revision50'));
    const offsets = new Set<number>();
    for (const e of evidence) {
      if (e.worldId !== worldId || e.resourceId !== resourceId || e.version !== version || e.excerpt !== text.slice(e.start,e.end) || !context) continue;
      const first = e.excerpt.indexOf(context);
      if (first < 0) continue;
      if (e.excerpt.indexOf(context,first+1) !== -1) invalid(promptText('wiki.feedback','revision56'));
      offsets.add(e.start + first + before.length);
    }
    if (offsets.size !== 1 || !offsets.has((range?.start ?? 0) + match + before.length)) invalid(promptText('wiki.feedback','revision59'));
    const start = [...offsets][0]!;
    const citations = sources.map(s => evidence.findIndex(e => e.worldId === worldId && e.resourceId === s.resourceId &&
      s.version === e.version && s.start === e.start && s.end === e.end));
    if (citations.includes(-1) || (basis === 'source' && !citations.length)) invalid(promptText('wiki.feedback','revision63'));
    return {id: crypto.randomUUID(), start, end:start+original.length, original, replacement, reason, basis, evidence:[...new Set(citations)]};
  }).sort((a,b) => a.start-b.start);
  reviseText(text, changes);
  return {worldId, resourceId, version, targetId, revision:state.revision, title:titleOf(state,row), changes};
}

export function prepareRevision(repo: WorkspaceRepository, parent: AgentTask, operationId: string, selectedIds: string[]) {
  const work = parent.worldAgent;
  if (work?.executor !== 'agents-sdk-v1' || parent.status !== 'completed' || work.request.searchOnly || work.request.delivery === 'read' ||
      !work.reply?.wikiRevision || work.reply.wiki) throw new AppError('TASK_STATE','没有可采纳的正文修订。',409);
  const p = work.reply.wikiRevision;
  const {worldId} = work.request;
  repo.queries.assertEditableWorld(worldId);
  const state = repo.read(false);
  if (worldId !== p.worldId || state.revision !== p.revision) stale();
  const {row, ref, text} = body(repo,state,worldId,p);
  const selected = p.changes.filter(c => selectedIds.includes(c.id));
  if (!selected.length || selected.length !== selectedIds.length || new Set(selectedIds).size !== selected.length) invalid('请只选择本提案中不重复的修订。');
  const cited = new Set(selected.flatMap(c => c.evidence));
  const {evidence} = work.reply;
  if ([...cited].some(i => !evidence[i]) || selected.some(c => c.basis === 'source' && !c.evidence.length ||
    !evidence.some(e => e.resourceId === ref.resource && e.version === ref.version && e.start <= c.start && e.end >= c.end &&
      text.slice(e.start,e.end) === e.excerpt))) stale();
  const reads: Target[] = [...work.reply.wikiReads ?? []];
  const ranges = evidence.map((e,i) => {
    const {resourceId, version, start, end} = e;
    if (e.worldId !== worldId || !state.resources.some(r => r.id === resourceId && r.version === version && r.worldId === worldId) ||
      start < 0 || end <= start || e.excerpt.length !== end-start) stale();
    if (!reads.some(t => t.kind === 'resource' && t.id === resourceId)) reads.push({kind:'resource',id:resourceId});
    return {resourceId,version,start,end,cited:cited.has(i)};
  });
  const fields = Object.fromEntries(Object.entries(row.fields).filter(([key]) => !key.startsWith('sys.')));
  const command = saveEntry(state,row,fields,[{fieldId:ref.fieldId, resourceId:ref.resource, sourceVersion:ref.version, text:reviseText(text,selected)}]);
  for (const change of command.changes) if (change.type === 'object.update') {
    change.set = { [ref.fieldId]: change.set![ref.fieldId]! };
    change.unset = [];
  }
  return {command:{...command,operationId}, reads, wikiEdit:{ proposalId:parent.id,worldId,entryId:row.id,selectedIds,ranges,
    sourceIds:[...new Set(ranges.filter(r => r.cited).map(r => r.resourceId))] }};
}
