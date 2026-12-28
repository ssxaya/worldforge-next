import { z } from 'zod';
import { effortSnapshot } from './model-effort.ts';
import { operations } from '../../contracts/collaboration.ts';
import { proposalStructureSchema, reworkSchema } from '../core/authorization.ts';
import { agentActionSchema, creationAdoptionSchema, creationRequestSchema, creationStructureSchema, policyInput, targetSchema } from '../core/authorization.ts';
import { commandSchema } from '../core/model.ts';
import { worldAgentWorkSchema, worldCheckEditSchema } from '../core/world-agent-schema.ts';
export { agentActionSchema };
const policy = policyInput.extend({ configured: z.boolean(), version: z.number().int().nonnegative() });
const requirement = z.object({ key: z.string(), operation: z.enum(operations), target: targetSchema.optional(), reason: z.string().optional(), protection: z.string().optional(), label: z.string().optional(), sessionEligible: z.boolean().optional() });
export const modelReplySchema = z.object({
  message: z.string().trim().min(1).max(16_000),
  blueprint: z.string().trim().min(1).max(64_000).optional(),
  structure: creationStructureSchema.optional(),
  assessment: z.object({
    established: z.array(z.string().trim().min(1).max(300)).min(1).max(12),
    deferred: z.array(z.string().trim().min(1).max(300)).max(12),
  }).strict().optional(),
  questions: z.array(z.object({
    title: z.string().trim().min(1).max(300),
    description: z.string().trim().min(1).max(450).optional(),
    options: z.array(z.string().trim().min(1).max(160)).max(4),
  }).strict()).max(6).optional(),
}).strict();
export const proposalSchema = modelReplySchema.extend({ reviewNotes:z.array(z.string().max(600)).max(540).optional(), structure: proposalStructureSchema.optional() });
export const creationReplySchema = proposalSchema.extend({ structure:creationAdoptionSchema.shape.structure, batchCount:z.int().optional(), coverage:z.int().optional(), candidateCount:z.int().optional(), basedOnRevision: z.number().int().nonnegative().optional() });
const conversation = creationRequestSchema.extend({
  modelIdentity: z.string(), reply: creationReplySchema.optional(),
});
export const collaborationSchema = z.object({
  worldAgentEnabled: z.boolean().optional(),
  eventId: z.number().int(), defaults: policy,
  sessions: z.array(z.object({ id: z.string().uuid(), name: z.string(), policy, operationGrants: z.record(z.string().uuid(), z.array(z.enum(operations))).optional(), fullWorldGrants: z.array(z.string().uuid()).optional() })),
  protections: z.array(z.object({ key: z.string(), target: targetSchema, enabled: z.boolean(), version: z.number().int() })),
  tasks: z.array(z.object({
    creationPreview: z.strictObject({ sequence:z.int().positive(), stage:z.enum(['materials','proposal','final']),
      entries:z.int().nonnegative(), relations:z.int().nonnegative(), batchCount:z.int().nonnegative() }).optional(),
    resolution:z.array(z.string()).optional(),originalCommand:commandSchema.optional(),
    comparison:z.object({ revision:z.int(), fields:z.array(z.object({key:z.string(),label:z.string(),before:z.array(z.unknown()),current:z.array(z.unknown()),proposed:z.array(z.unknown())})) }).optional(),
    effort: effortSnapshot.optional(), id: z.string().uuid(), sessionId: z.string().uuid(), title: z.string(), intent: z.enum(['read', 'change']), reads: z.array(targetSchema), command: commandSchema.optional(), status: z.enum(['queued', 'running', 'waiting', 'blocked', 'paused', 'interrupted', 'conflict', 'failed', 'completed', 'cancelled']), step: z.string(), version: z.number().int(), policy: policy.optional(), grants: z.array(z.string()), operationGrants: z.array(z.enum(operations)).optional(), fullWorldGrant: z.boolean().optional(), requestedFullWorldGrant: z.literal(true).optional(), needed: z.array(requirement), createdAt: z.string(), updatedAt: z.string(), receipt: z.object({ operationId: z.string().uuid(), revision: z.number().int() }).optional(), result: z.array(z.object({ target: targetSchema, value: z.unknown() })).optional(), error: z.string().optional(), retryable: z.boolean().optional().describe('失败是否允许继续原任务；false需重新准备，旧失败省略时可继续后重新核验。'), conversation: conversation.optional(), hasSavedProposal: z.literal(true).optional(), reviewOnly: z.literal(true).optional(), promptVersion:z.string().optional(), promptKeys:z.array(z.string()).optional(), creationSkills: z.array(z.object({ name:z.string(), version:z.int().positive() })).optional(), creationExecutor: z.literal('agents-sdk-v1').optional(), creationBaseline: z.object({ resourceId: z.uuid(), version: z.number().int().positive() }).nullable().optional(), worldAgent: worldAgentWorkSchema.optional(), partialReply: z.string().optional(), wikiEdit: z.object({ proposalId: z.uuid(), worldId: z.uuid(), entryId: z.uuid(), sourceIds: z.array(z.uuid()),
      selectedItems:z.array(z.string()).optional(), selectedIds: z.array(z.uuid()).min(1).max(20).optional(), ranges: z.array(z.object({ resourceId: z.uuid(), version: z.int().positive(),
        start: z.int().nonnegative(), end: z.int().positive(), cited: z.boolean() })).optional() }).optional(), checkEdit: worldCheckEditSchema.optional(), rework: reworkSchema.optional(), reworkResult: creationAdoptionSchema.pick({ blueprint: true, structure: true }).optional(), adoption: creationAdoptionSchema.optional() })),
});
