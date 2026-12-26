import { z } from 'zod';
import { operations, type AgentTask, type Policy, type Protection, type Requirement, type Target } from '../../contracts/collaboration.ts';
import type { Difference, WorkspaceState, ContentObject } from '../../contracts/workspace.ts';
import { canonical, commandSchema } from './model.ts';
import { worldAgentRequestSchema, worldCheckEditSchema, worldCheckRequestSchema } from './world-agent-schema.ts';
export const targetSchema = z.object({ kind: z.enum(['object', 'field', 'resource', 'definition']), id: z.union([z.string().uuid(), z.enum(['sys.id', 'sys.kind', 'sys.created', 'sys.updated', 'sys.version'])]), objectId: z.string().uuid().optional() }).strict().refine(t => !t.objectId || t.kind === 'field', 'objectId仅用于某个条目内的字段。');
export const policyInput = z.object({ configured: z.literal(true), initiative: z.enum(['respond', 'suggest', 'advance']), contribution: z.enum(['organize', 'expand', 'create']), permissions: z.object({ read: z.enum(['allow', 'ask', 'deny']), create: z.enum(['allow', 'ask', 'deny']), modify: z.enum(['allow', 'ask', 'deny']), delete: z.enum(['allow', 'ask', 'deny']), save: z.enum(['allow', 'ask', 'deny']), apply: z.enum(['allow', 'ask', 'deny']) }).strict() }).strict();
const control = (type: 'task.approve' | 'task.pause' | 'task.resume' | 'task.cancel') => z.object({ type: z.literal(type), id: z.string().uuid(), expectedVersion: z.number().int().nonnegative() }).strict().describe(type === 'task.resume' ? '继续暂停、中断或可重试失败的原任务，保留原计划/操作编号/授权；冲突和无效方案不能重试。' : type === 'task.cancel' ? '取消未完成任务，包括失败和冲突；不回滚已提交成果。' : '用户控制指定任务，版本必须匹配。');
const offset = z.number().int().nonnegative().max(100_000_000);
const candidateKey = z.string().min(1).max(40).regex(/^[\w-]+$/);
const basis = z.object({
  kind: z.enum(['idea', 'blueprint', 'source', 'candidate']),
  excerpt: z.string().trim().min(1).max(320).optional(),
  sourceIndex: z.number().int().min(0).max(9999).optional(),
  start: offset.optional(), end: offset.optional(),
}).strict();
export const creationStructureSchema = z.object({
  entries: z.array(z.object({
    key: candidateKey, title: z.string().trim().min(1).max(120), body: z.string().max(4000).optional(),
    existingId: z.string().uuid().optional(), concept: z.string().trim().min(1).max(80).optional(), basis: basis.optional(),
    fields: z.array(z.object({ name: z.string().trim().min(1).max(80), value: z.string().trim().min(1).max(1000) }).strict()).max(6).optional(),
  }).strict()).max(12),
  relations: z.array(z.object({ title: z.string().trim().min(1).max(120), source: candidateKey, target: candidateKey, basis: basis.optional() }).strict()).max(16),
  openQuestions: z.array(z.string().trim().min(1).max(300)).max(12).optional(),
}).strict();
// The SDK submits small batches. Only the combined, reviewed proposal crosses the adoption API.
export const proposalStructureSchema = creationStructureSchema.extend({
  entries: z.array(creationStructureSchema.shape.entries.element).max(120),
  relations: z.array(creationStructureSchema.shape.relations.element).max(160),
});
// Only manual adoption accepts destructive field choices. The model tool keeps the original closed schema.
const proposalEntry=proposalStructureSchema.shape.entries.element;
const adoptionField=proposalEntry.shape.fields.unwrap().element.extend({
  fieldId:z.uuid().optional(),operation:z.enum(['fill','append','replace','remove']).optional()
});
const adoptionStructure=proposalStructureSchema.extend({
  entries:z.array(proposalEntry.extend({fields:z.array(adoptionField).max(6).optional()})).max(120)
});
export const creationAdoptionSchema = z.object({
  versionId: z.uuid().optional(),
  batch: z.int().nonnegative().optional(), proposalId: z.string().uuid(), blueprint: z.string().trim().min(1).max(64_000).optional(), structure: adoptionStructure.optional(),
}).strict();
export const reworkSchema = z.strictObject({
  worldId: z.uuid(), proposalId: z.uuid(), batch: z.int().nonnegative().optional(), versionId: z.uuid().optional(),
  feedback: z.string().trim().min(1).max(4000),
  targets: z.array(z.strictObject({ key: z.string().min(1).max(100), start: offset.optional(), end: offset.optional() })).min(1).max(1000),
});
export const sourceQuoteSchema = z.object({
  worldId: z.string().uuid(), resourceId: z.string().uuid(), version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  start: offset.optional(), end: offset.optional(),
}).strict().refine(item => item.start === undefined && item.end === undefined ||
  item.start !== undefined && item.end !== undefined && item.end > item.start, '引用需要有效的起止位置。');
export const creationRequestSchema = z.object({
  bodyEnabled: z.boolean().optional(),
  phase: z.enum(['foundation', 'refine']).optional(),
  workbench: z.literal(true).optional(), entryIds: z.array(z.uuid()).max(12).optional(),
  worldId: z.string().uuid(), prompt: z.string().trim().max(4000).describe('仅 foundation 可传空串以启动预设构思。'),
  materials: z.strictObject({ mode: z.enum(['quick', 'complete']), budget: z.int().min(3).max(10000), embeddings: z.string().min(1).max(500).optional() }).optional(),
  quotes: z.array(sourceQuoteSchema).max(10000), mode: z.enum(['suggest', 'apply']),
  expectedModelRevision: z.number().int().nonnegative(),
}).strict();
export const agentActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('policy.update'), sessionId: z.string().uuid().optional(), expectedVersion: z.number().int().nonnegative(), policy: policyInput }).strict(),
  z.object({ type: z.literal('session.create'), id: z.string().uuid(), name: z.string().trim().min(1).max(100) }).strict(),
  z.object({ type: z.literal('session.clear-operation-grants'), id: z.string().uuid(), worldId: z.string().uuid() }).strict().describe('撤销本会话本世界的持续授权，包括未完成任务继承的持续授权。保留任务单独批准与已写入结果。'),
  z.object({ type: z.literal('protection.set'), target: targetSchema, enabled: z.boolean(), expectedVersion: z.number().int().nonnegative() }).strict(),
  z.object({ type: z.literal('task.enqueue'), id: z.string().uuid(), sessionId: z.string().uuid(), title: z.string().trim().min(1).max(200), intent: z.enum(['read', 'change']), reads: z.array(targetSchema).max(1000), command: commandSchema.optional() }).strict(),
  z.object({ type: z.literal('task.compose'), id: z.string().uuid(), sessionId: z.string().uuid(), request: creationRequestSchema.refine(r=>!!r.prompt || r.phase==='foundation','请填写消息。'), authorizeWorld: z.literal(true).optional() }).strict(),
  z.object({ type: z.literal('task.world-agent'), id: z.uuid(), sessionId: z.uuid(), request: worldAgentRequestSchema }).strict(),
  z.object({ type: z.literal('task.world-check'), id: z.uuid(), sessionId: z.uuid(), request: worldCheckRequestSchema }).strict(),
  z.object({ type: z.literal('task.decline-check'), id: z.uuid(), expectedVersion: z.int().nonnegative() }).strict(),
  z.object({ type: z.literal('task.check-decision'), id: z.uuid(), expectedVersion: z.number().int().nonnegative(), decision: z.enum(['keep', 'dismiss']) }).strict(),
  z.strictObject({ type: z.literal('task.wiki-revise'), id: z.uuid(), proposalId: z.uuid(), selectedIds: z.array(z.uuid()).min(1).max(20) }),
  z.strictObject({ type: z.literal('task.wiki-apply'), id: z.uuid(), proposalId: z.uuid(), selectedItems:z.array(z.string().min(1).max(160)).min(1).max(1000).optional() }),
  z.object({ type: z.literal('task.check-apply'), id: z.uuid(), edit: worldCheckEditSchema }).strict(),
  creationAdoptionSchema.extend({ type: z.literal('task.adopt'), id: z.string().uuid() }).strict(),
  z.strictObject({ type: z.literal('task.rework'), id: z.uuid(), request: reworkSchema }),
  z.object({ type: z.literal('task.allow-operation'), id: z.string().uuid(), expectedVersion: z.number().int().nonnegative(), operation: z.enum(operations) }).strict(),
  z.strictObject({type:z.literal('task.exclude-source'),id:z.uuid(),expectedVersion:z.int().nonnegative(),resourceId:z.uuid()}),
  z.object({ type: z.literal('task.reject'), id: z.string().uuid(), expectedVersion: z.number().int().nonnegative() }).strict(),
  z.strictObject({ type:z.literal('task.resolve'), id:z.uuid(), expectedVersion:z.int().positive(), revision:z.int().nonnegative(),
    decisions:z.array(z.strictObject({key:z.string().max(90), choice:z.enum(['current','proposed','manual']), value:z.array(z.unknown()).optional()})).min(1).max(1000) }),
  control('task.approve'), control('task.pause'), control('task.resume').extend({ useDefaultEffort:z.literal(true).optional().describe('仅在强度参数被拒后明确接受使用服务默认重试。'), reviewOnly:z.literal(true).optional().describe('结束本轮生成，仅在本机核对已保存的候选。不可同时指定预算。'), budget:z.int().min(3).max(10000).optional() }), control('task.cancel'),
]);
export function initialPolicy(): Policy { return { configured: false, initiative: 'respond', contribution: 'organize', permissions: Object.fromEntries(operations.map(o => [o, 'ask'])) as Policy['permissions'], version: 0 }; }
export const targetKey = (target: Target) => canonical(target);
export const queryGrantKey=(worldId:string)=>'read:query:'+worldId;
export const wikiScope=(revision:number)=>'wiki:'+revision;
export const resourceScope=(id:string,version:number)=>'resource:'+id+':v'+version;

/** Convert scoped reads only for the child command's actual, same-world dependencies.
 * Keep the protection suffix so a newer protection will never match an old grant. */
export function delegatedReads(grants:string[], worldId:string, reads:Target[], state:WorkspaceState) {
  return reads.flatMap(target=>{
    const key='read:'+targetKey(target);
    const scopes=[wikiScope(state.revision)];
    if(target.kind==='resource') {
      const file=state.resources.find(r=>r.id===target.id && r.worldId===worldId);
      if(!file) return [];
      scopes.push(resourceScope(file.id,file.version));
    } else if(target.kind==='object' || target.objectId) {
      if(!state.objects.some(row=>row.id===(target.objectId??target.id) && row.worldId===worldId)) return [];
    } else if(!state.definitions.some(d=>d.id===target.id && d.scope===worldId)) return [];
    const ordinary=grants.includes(queryGrantKey(worldId))?[key]:[];
    return ordinary.concat(scopes.flatMap(scope=>grants.flatMap(g=>{
      const prefix=key+':'+scope;
      return g===prefix || g.startsWith(prefix+':protection:') ? [key+g.slice(prefix.length)] : [];
    })));
  });
}
const requirement = (operation: Requirement['operation'], target?: Target): Requirement => ({ key: `${operation}:${target ? targetKey(target) : '*'}`, operation, ...(target ? { target } : {}) });
/** Use actual prepared differences, including indirect relation/configuration changes. */
export function requirements(task: AgentTask, changes: Difference[], before: WorkspaceState, after: WorkspaceState): Requirement[] {
  const result = readRequirements(task.reads);
  const affectedDefinitions = new Set<string>();
  for (const diff of changes) {
    if (diff.collection === 'worlds') continue;
    const kind = diff.collection === 'objects' ? 'object' : diff.collection === 'definitions' ? 'definition' : 'resource';
    const operation = diff.before === null ? 'create' : diff.after === null ? 'delete' : 'modify';
    result.push(requirement(operation, { kind, id: diff.id }));
    if (kind === 'definition') affectedDefinitions.add(diff.id);
    if (kind === 'object') {
      const a = diff.before as ContentObject | null, b = diff.after as ContentObject | null;
      for (const fid of new Set([...Object.keys(a?.fields ?? {}), ...Object.keys(b?.fields ?? {})])) if (!fid.startsWith('sys.') && canonical(a?.fields[fid]) !== canonical(b?.fields[fid])) result.push(requirement(operation, { kind: 'field', id: fid, objectId: diff.id }));
    }
  }
  for (const object of [...before.objects, ...after.objects]) for (const fid of Object.keys(object.fields)) if (affectedDefinitions.has(fid)) {
    result.push(requirement('modify', { kind: 'object', id: object.id }), requirement('modify', { kind: 'field', id: fid, objectId: object.id }));
  }
  if (task.command) result.push(requirement('save'), requirement('apply'));
  return [...new Map(result.map(r => [r.key, r])).values()];
}
function matches(p: Target, target: Target) {
  if (p.kind === 'object') return (target.kind === 'object' && p.id === target.id) || (target.kind === 'field' && p.id === target.objectId);
  if (p.kind === 'definition') return p.id === target.id && ['definition', 'field'].includes(target.kind);
  if (p.kind === 'field') return p.id === target.id && ['definition', 'field'].includes(target.kind) && (!p.objectId || p.objectId === target.objectId);
  return target.kind === 'resource' && p.id === target.id;
}
export function hasActiveProtection(item: Requirement, protections: Protection[]): boolean {
  const target = item.target;
  return item.operation !== 'read' && Boolean(target && protections.some(protection => protection.enabled && matches(protection.target, target)));
}
export function readRequirements(targets: Target[]) {
  return targets.map(target => requirement('read',target));
}

/** Legacy tasks can ask for all instances of a field or for a raw original.
 * Check the records behind those reads without returning extra objects. */
export function explicitReadTargets(targets:Target[],state:WorkspaceState):Target[] {
  const fields=new Set(targets.filter(t=>t.kind==='field' && !t.objectId).map(t=>t.id));
  const files=new Set(targets.filter(t=>t.kind==='resource').map(t=>t.id));
  if(!fields.size && !files.size) return targets;
  const resourceFields=new Set(state.definitions.filter(d=>d.type==='resource').map(d=>d.id));
  const result=[...targets];
  for(const object of state.objects) {
    for(const [id,values] of Object.entries(object.fields)) {
      if(fields.has(id)) result.push({kind:'field',id,objectId:object.id});
      if(files.size && resourceFields.has(id) && values.some(v=>files.has((v as {resource:string}).resource)))
        result.push({kind:'object',id:object.id});
    }
  }
  return [...new Map(result.map(t=>[targetKey(t),t])).values()];
}
export function missingPermissions(task: AgentTask, all: Requirement[], protections: Protection[], sessionAllows: (item: Requirement) => boolean = () => false, readState?: Pick<WorkspaceState,'objects'>): Requirement[] {
  const result: Requirement[] = [];
  const grants = new Set(task.grants);
  for (const r of all) {
    const decision = task.policy?.configured ? task.policy.permissions[r.operation] : 'ask';
    if (decision !== 'allow' && !sessionAllows(r) && !grants.has(r.key)) result.push({ ...r, reason: decision === 'deny' ? '原任务权限禁止此操作，需用户明确给予本任务额外授权。' : '此操作需要用户授权。' });
    const target = r.target;
    const object = r.operation === 'read' && readState && target?.kind === 'object' ? readState.objects.find(item => item.id === target.id) : undefined;
    if ((r.operation !== 'read' || readState) && target) for (const p of protections.filter(p => p.enabled && (
      matches(p.target, target) || object && (p.target.kind === 'definition' || p.target.kind === 'field') &&
      (!p.target.objectId || p.target.objectId === object.id) && Object.hasOwn(object.fields, p.target.id)
    ))) {
      const key = `${r.key}:protection:${p.key}:${p.version}`;
      if (!grants.has(key)) result.push({ ...r, key, protection: p.key, reason: '内容受保护，需要本任务的明确授权。' });
    }
  }
  return result;
}
