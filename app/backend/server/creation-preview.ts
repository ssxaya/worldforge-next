import { z } from 'zod';
import type Database from 'better-sqlite3';
import type { AgentTask, Protection } from '../../contracts/collaboration.ts';
import type { CreationPreview, CreationPreviewRequest, CreationStructure } from '../../contracts/creation-chat.ts';
import { missingPermissions, proposalStructureSchema, readRequirements } from '../core/authorization.ts';
import { AppError } from '../core/errors.ts';
import { assertCreationBaseline } from './creation-baseline.ts';
import { CreationBatches } from './creation-batches.ts';
import { readBatch } from './space-batches.ts';
import type { WorkspaceReads } from './workspace-reads.ts';

const entry = proposalStructureSchema.shape.entries.element;
const relation = proposalStructureSchema.shape.relations.element;
const counter = z.int().nonnegative();
export const previewRequest = z.strictObject({
  worldId: z.uuid(), sessionId: z.uuid(), taskId: z.uuid(), source: z.enum(['proposal','material']),
  batch: counter.optional().describe('仅 material 必填，从 0 开始'),
  knownSequence: counter.optional().describe('仅用于同一来源及批次的列表刷新'),
  key: entry.shape.key.optional(), expectedSequence: counter.optional().describe('单条详情和 key 一同提供'),
}).refine(input => (input.source === 'material') === (input.batch !== undefined)
  && (input.key !== undefined) === (input.expectedSequence !== undefined)
  && !(input.key !== undefined && input.knownSequence !== undefined));
export const previewResponse = z.strictObject({
  sequence: counter, status: z.enum(['snapshot','detail','unchanged','empty','final','refresh']),
  bodyKeys: z.array(entry.shape.key).optional(), missing: counter.optional(), omitted: counter.optional(),
  structure: z.strictObject({
    entries: z.array(entry.pick({ key:true, title:true, concept:true, existingId:true })).max(120),
    relations: z.array(relation.omit({ basis:true })).max(160),
  }).optional(), entry: entry.optional(),
});

function notFound(): never { throw new AppError('NOT_FOUND','当前范围没有可预览的内容。',404); }
function stale(): never { throw new AppError('VERSION_CONFLICT','构思依据已变化，请重新核对。',409); }

// Unlike gate(), this check never advances a task, queues a permission request
// or prepares a write. Only the task's actual read targets can grant access.
export function assertPreviewAccess(task: AgentTask, queries: WorkspaceReads, protections: Protection[]) {
  const request = task.conversation;
  if (!request?.phase || task.creationExecutor !== 'agents-sdk-v1' || task.adoption || task.rework || !task.policy ||
    task.status === 'cancelled' || task.status === 'conflict' || task.retryable === false && task.status === 'failed') notFound();
  const { worldId, quotes } = request;
  queries.assertEditableWorld(worldId);
  assertCreationBaseline(task, queries.entry(worldId,worldId,true));
  const resources = new Map<string,number>();
  const owners = new Set<string>();
  for (const target of task.reads) {
    if (target.kind === 'object') owners.add(target.id);
    else if (target.kind === 'resource') {
      const resource = queries.ownedResource(worldId,target.id);
      if (!resource) stale();
      resources.set(resource.id, resource.version);
      for (const id of queries.resourceReferenceOwners(worldId,target.id)) owners.add(id);
    } else notFound();
  }
  if (!owners.has(worldId) || quotes.some(q => q.worldId !== worldId || resources.get(q.resourceId) !== q.version)) stale();
  const objects = Array.from(owners, id => queries.ownedObject(worldId,id) ?? stale());
  const reads = [...Array.from(owners, id => ({kind:'object' as const,id})),
    ...Array.from(resources.keys(), id => ({kind:'resource' as const,id}))];
  const missing = missingPermissions(task,readRequirements(reads),protections,
    () => Boolean(task.fullWorldGrant || task.policy?.permissions.read !== 'deny' && task.operationGrants?.includes('read')), { objects });
  if (missing.length) throw new AppError('PERMISSION_REQUIRED','请核对本轮构思的读取权限。',403);
}

export function readMaterialBatch(db: Database.Database, task: AgentTask, part: number) {
  const request = task.conversation;
  if (request?.materials?.mode !== 'complete') notFound();
  const batch = readBatch(db, task.id, part);
  if (!batch) notFound();
  const quote = request.quotes[batch.sourceIndex];
  if (!quote || batch.start < (quote.start ?? 0) || batch.end <= batch.start ||
    quote.end !== undefined && batch.end > quote.end) stale();
  return batch;
}

export function readPreview(db: Database.Database, task: AgentTask, input: CreationPreviewRequest): CreationPreview {
  const marker = task.creationPreview;
  const sequence = marker?.sequence ?? 0;
  let structure: CreationStructure;
  let missing = 0, omitted = 0;
  if (input.source === 'material') {
    if (input.batch === undefined || input.batch >= (marker?.batchCount ?? task.conversation?.reply?.batchCount ?? 0)) notFound();
    structure = readMaterialBatch(db,task,input.batch).structure;
  } else {
    if (task.conversation?.reply) return { sequence, status:'final' };
    if (!marker || marker.stage !== 'proposal') return { sequence, status:'empty' };
    const snapshot = new CreationBatches(db,task.id,()=>{}).preview();
    if (!snapshot) return { sequence, status:'empty' };
    ({ structure, missing, omitted } = snapshot);
  }
  if (input.key !== undefined) {
    if (input.expectedSequence !== sequence) return { sequence, status:'refresh' };
    const row = structure.entries.find(item => item.key === input.key);
    if (!row) notFound();
    // A failed citation can be kept for later review, never expose it as verified evidence.
    const basis = row.basis?.kind === 'candidate' ? {kind:'candidate' as const} : row.basis;
    return { sequence, status:'detail', entry:{ ...row,basis } };
  }
  if (input.knownSequence === sequence) return { sequence, status:'unchanged' };
  return {
    sequence, status:'snapshot', missing, omitted,
    bodyKeys: structure.entries.flatMap(row => row.body?.trim() ? [row.key] : []),
    structure: {
      entries: structure.entries.map(({key,title,concept,existingId}) => ({key,title,concept,existingId})),
      relations: structure.relations.map(({source,target,title}) => ({source,target,title})),
    },
  };
}
