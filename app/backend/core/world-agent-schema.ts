import { compositeInput, identityInput,batchInput,spaceInput } from './composite-input.ts';
import { z } from 'zod';

const version = z.number().int().min(1);
export const worldSourceSchema = z.object({ resourceId: z.uuid(), version }).strict();
const evidence = worldSourceSchema.extend({ worldId: z.uuid(), path: z.string(), objectId: z.uuid().optional(), start: z.number().int().nonnegative(), end: z.number().int().positive(), excerpt: z.string() });
const question = z.string().trim().min(1).max(4000);
const range = z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() }).strict()
  .refine(item => item.end > item.start && item.end - item.start <= 6000, '引用范围最多 6000 字。');
const rangedSource = worldSourceSchema.extend({ range: range.optional() });
const check = z.object({ question, sources: z.array(rangedSource).min(1).max(12) }).strict();
export const worldAgentRequestSchema = z.object({
  reviewLimit:z.int().min(3).max(10000).optional(),
  delivery: z.enum(['read','preview','delegate']).optional().describe('仅查、预览或按本轮明确委托执行。缺省只交候选。searchOnly 只能搭配 read。'),
  searchOnly: z.literal(true).optional(),
  worldId: z.uuid(), prompt: question, objects: z.array(z.object({ id: z.uuid(), version }).strict()).max(12),
  sources: z.array(rangedSource).max(100), expectedModelRevision: z.number().int().nonnegative(),
}).strict().refine(r=>r.reviewLimit!==undefined?r.delivery==='read'&&r.sources.length>0&&!r.objects.length:r.sources.length<=12,
  '逐份核对仅接受空间文件或选段，普通问答最多 12 份。').refine(r => !r.searchOnly || !r.delivery || r.delivery === 'read', '只读搜索不能同时要求交付修改。');
export const worldCheckRequestSchema = check.extend({
  worldId: z.uuid(), proposalId: z.uuid().optional(), expectedModelRevision: z.number().int().nonnegative(),
});
const evidenceIndex = z.number().int().min(0).max(11);
const replacement = z.string().max(8000);
export const worldCheckEditSchema = z.object({ start:z.int().nonnegative().optional(), checkId: z.uuid(), findingIndex: z.number().int().nonnegative(), evidenceIndex, replacement }).strict();
const wikiProposal = z.object({
  revision: z.int(), targetId: z.uuid().nullable(), title: z.string(), append: z.string(),
  fields: z.array(z.object({ id: z.uuid(), name: z.string(), value: z.string(), previous: z.string().optional() })),
  relation: z.object({ name: z.string(), otherId: z.uuid(), otherTitle: z.string(), direction: z.enum(['in','out']) }).optional(),
  basis: z.enum(['source','user','inference','creation']), reason: z.string(), sourceIds: z.array(z.uuid()),
});
const wikiRevision = z.strictObject({
  worldId: z.uuid(), revision: z.int(), targetId: z.uuid(), title: z.string(), resourceId: z.uuid(), version,
  changes: z.array(z.strictObject({
    id: z.uuid(), start: z.int().nonnegative(), end: z.int().nonnegative(), original: z.string(), replacement: z.string(),
    reason: z.string(), basis: wikiProposal.shape.basis, evidence: z.array(z.int().nonnegative()),
  })).min(1).max(20),
});
export const worldAgentWorkSchema = z.discriminatedUnion('executor', [z.object({
  executor: z.literal('agents-sdk-v1'), modelIdentity: z.string(), request: worldAgentRequestSchema,
  delegation: z.strictObject({ kind:z.enum(['read','preview','execute']), reason:z.string(), executionId:z.uuid().optional() }).optional(),
  reviewedSources: z.array(worldSourceSchema).optional(),
  restoredEvidence: z.array(rangedSource).optional(),
  checkDeclined: z.literal(true).optional(),
  review:z.strictObject({limit:z.int().min(3).max(10000),used:z.int().nonnegative(),done:z.array(z.int().nonnegative()),
    excluded:z.array(z.int().nonnegative()),waiting:z.array(z.int().nonnegative()),current:z.int().nonnegative().optional(),
    offset:z.int().nonnegative().optional()}).optional(),
  toolProgress: z.object({ calls: z.int().min(0).max(6), skills: z.array(z.object({ name: z.string(), version: z.int().positive() })) }).optional(),
  completedLookups: z.array(z.object({ key: z.string(), evidence: z.array(rangedSource) })).optional(),
  reply: z.object({
    historyHits:z.array(z.strictObject({revision:z.int(),operationId:z.uuid()})).optional(),graphIds:z.array(z.uuid()).max(12).optional(),
    edit:z.strictObject({
      revision:z.int(),entryId:z.uuid(),title:z.string(),basis:wikiProposal.shape.basis,reason:z.string(),input:z.union([compositeInput,identityInput,batchInput,spaceInput]),notes:z.array(z.string()).optional(),
      items:z.array(z.strictObject({id:z.string(),label:z.string(),before:z.string(),after:z.string()})).min(1),
    }).optional(),
    coverage: z.array(z.strictObject({
      key:z.string(), query:z.string(), kind:z.enum(['wiki','text']), mode:z.enum(['all','link','mention']).optional(),
      offset:z.int().nonnegative(), next:z.int().nonnegative().nullable(), ids:z.array(z.uuid()), partial:z.boolean(),
    })).optional(),
    wiki: wikiProposal.optional(), wikiRevision: wikiRevision.optional(),
    wikiReads: z.array(z.object({ kind: z.enum(['object','definition','field','resource']), id: z.uuid() })).optional(),
    matches: z.array(z.object({ id: z.uuid(), title: z.string(), version, explicit: z.boolean() })).optional(), message: z.string(), evidence: z.array(evidence), check: check.optional() }).refine(r => [r.wiki,r.wikiRevision,r.edit].filter(Boolean).length <= 1).optional(),
}), z.object({
  executor: z.literal('typescript-check-v1'), modelIdentity: z.string(), request: worldCheckRequestSchema,
  findings: z.array(z.object({ rule: z.enum(['source-missing', 'source-version', 'insufficient-evidence', 'meaning', 'permission-required']), message: z.string(),
    coverage:z.array(worldSourceSchema.extend({start:z.int().nonnegative(),end:z.int().positive(),size:z.int().positive()})).optional(),
    choices:z.array(z.object({start:z.int().nonnegative(),context:z.string()})).optional(),
    source: worldSourceSchema.optional(), evidence: z.array(evidence).optional(), suggestion: z.object({ evidenceIndex, replacement }).optional() })).optional(),
  decision: z.enum(['keep', 'dismiss']).optional(),
})]);
