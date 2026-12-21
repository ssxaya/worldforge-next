import { createHash, createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.ts';
import { canonical, kindOf } from '../core/model.ts';
import { hasActiveProtection, requirements } from '../core/authorization.ts';
import type { AgentTask, CollaborationView, Policy, Target } from '../../contracts/collaboration.ts';
import type { RecoveryRequest, RecoveryResult } from '../../contracts/recovery.ts';
import type { Change, ContentObject, Definition, Difference, HistoryRecord, Resource, WorkspaceState } from '../../contracts/workspace.ts';
import type { WorkspaceRepository } from './workspace.ts';

const uuid = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.int().nonnegative();
const recoveryScopeSchema = z.union([
  z.strictObject({ kind: z.enum(['operation', 'task', 'session']), id: uuid }),
  z.strictObject({ kind: z.literal('version'), revision }),
]);
export const recoverySchema = z.strictObject({
  worldId: uuid, operationId: uuid, scope: recoveryScopeSchema,
  selection: z.array(z.strictObject({ id: uuid, fieldId: uuid.optional() })).min(1).max(1000).optional(),
  confirm: digest.optional(),
}) satisfies z.ZodType<RecoveryRequest>;
export const recoveryHistorySchema = z.strictObject({ requestHash: digest, scope: recoveryScopeSchema, operations: z.array(uuid) });
const displayPart=z.strictObject({key:z.string().optional(),text:z.string().optional(),version:z.int().optional()});
type DisplayPart=z.infer<typeof displayPart>;
export const recoveryResultSchema = z.strictObject({
  notices:z.array(z.strictObject({message:z.string(),key:z.string(),args:z.record(z.string(),z.union([z.string(),z.number()])).optional()})).optional(),
  revision, items: z.array(z.strictObject({
    category:z.string().optional(),beforeDisplay:z.array(displayPart).optional(),afterDisplay:z.array(displayPart).optional(),
    id: uuid, fieldId: uuid.optional(), label: z.string(), before: z.string(), after: z.string(),
    state: z.enum(['ready', 'blocked', 'unchanged']),
  })),
  blockers: z.array(z.string()), warnings: z.array(z.string()), token: digest.optional(),
  receipt: z.strictObject({ operationId: uuid, revision }).optional(),
}) satisfies z.ZodType<RecoveryResult>;

const keys = new WeakMap<WorkspaceRepository, Buffer>();
function signingKey(workspace: WorkspaceRepository) {
  let key = keys.get(workspace);
  if (!key) { key = randomBytes(32); keys.set(workspace, key); }
  return key;
}
const hash = (data: unknown) => createHash('sha256').update(canonical(data)).digest('hex');
const same = (x: unknown, y: unknown) => canonical(x) === canonical(y);
const unavailable = (): never => { throw new AppError('NOT_FOUND', '未找到当前世界可恢复的历史，请重新选择。', 404,{reason:'recovery_missing'}); };
const conflict = (message:string,reason='recovery_incomplete'):never=>{throw new AppError('VERSION_CONFLICT',message,409,{reason});};
const fields = (obj: ContentObject) => Object.fromEntries(Object.entries(obj.fields).filter(([k]) => !k.startsWith('sys.')));
function text(value: unknown): string {
  if (value == null) return '无';
  if (Array.isArray(value)) return value.length ? value.map(text).join('、') : '空列表';
  if (typeof value === 'string') return value || '空文本';
  if (typeof value === 'boolean') return value ? '是' : '否';
  const raw = canonical(value);
  return raw.length > 500 ? raw.slice(0, 500) + '…' : raw;
}
const owner = (d: Difference) => {
  const value = (d.after ?? d.before) as ContentObject | Resource | Definition;
  return d.collection === 'worlds' ? d.id : 'scope' in value ? value.scope : value.worldId;
};
function changedFields(d: Difference) {
  const a = d.before ? fields(d.before as ContentObject) : {}, b = d.after ? fields(d.after as ContentObject) : {};
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => !same(a[k], b[k]));
}

function isResourceLink(value: unknown): value is { resource: string; version: number } {
  return !!value && typeof value === 'object' && 'resource' in value && typeof value.resource === 'string' &&
    'version' in value && typeof value.version === 'number';
}

// Restore both halves of a conversion even when the old and new value types overlap.
// Pinned links may keep their historical version; the restored file head has the same bytes.
function pairedChanges(rows: HistoryRecord[], selected: (id: string, fieldId?: string) => boolean,
  state: WorkspaceState, block: (message:string,key:string) => void) {
  const resources = new Set(state.definitions.filter(d => d.type === 'resource').map(d => d.id));
  for (const row of rows) {
    const conversions = new Set(row.changes.filter(d => d.collection === 'definitions' && d.before && d.after).map(d => d.id));
    const files = new Set(row.changes.filter(d => d.collection === 'resources' && d.before && d.after).map(d => d.id));
    for (const d of row.changes) {
      if (d.collection !== 'objects') continue;
      for (const fieldId of changedFields(d)) {
        const included = selected(d.id, fieldId);
        if (conversions.has(fieldId) && selected(fieldId) !== included) block('请同时恢复转换过的字段定义和值。','pairField');
        if (!files.size || !resources.has(fieldId)) continue;
        const references = (v: unknown) => ((v as ContentObject | null)?.fields[fieldId] ?? []).filter(isResourceLink);
        const before = references(d.before), after = references(d.after);
        if (before.some(a => files.has(a.resource) && selected(a.resource) !== included &&
            after.some(b => b.resource === a.resource && b.version !== a.version))) {
          block('文件和正文引用曾一起更新，请同时选择这两项。','pairBody');
        }
      }
    }
  }
}

/** A read-only task may have no history record. Use actual evidence or a completed
 * explicit read, never the title, free text or a guessed chronological link. */
function referencedBy(task: AgentTask, worldId: string, id: string, fieldId?: string) {
  if (task.status !== 'completed' || task.receipt) return;
  const work = task.worldAgent;
  if (work?.request.worldId === worldId) {
    if (work.executor === 'agents-sdk-v1' && work.reply &&
        (work.request.objects.some(o => o.id === id) || work.reply.evidence.some(e => e.resourceId === id || e.objectId === id))) return '引用';
    if (work.executor === 'typescript-check-v1' && work.findings?.some(f => f.evidence?.some(e => e.resourceId === id || e.objectId === id))) return '引用';
  }
  const chat = task.conversation;
  if (chat?.worldId === worldId && chat.reply && (chat.entryIds?.includes(id) || chat.quotes.some(q => q.resourceId === id))) return '引用';
  if (task.result?.some(({ target }) => target.id === id || target.objectId === id && target.id === fieldId)) return '阅读';
}

type Step = { row: HistoryRecord; d: Difference };
type Subject = ContentObject | Resource | Definition;
function summary(value: Subject | null, state: WorkspaceState) {
  if (!value) return null;
  if ('fields' in value) return { kind: kindOf(value), fields: fields(value) };
  const { version, ...data } = value;
  if ('path' in data) {
    const file = state.resourceVersions.find(v => v.id === value.id && v.version === version);
    return { path: data.path, hash: file?.hash, mime: file?.mime, space: data.space };
  }
  return data;
}

/** Only infer a legacy owner from actual stored before/after identities. No title or clock matching. */
function selectRows(input: RecoveryRequest, history: HistoryRecord[], view: CollaborationView) {
  const { scope, worldId } = input;
  const tasks = new Map(view.tasks.map(t => [t.id, t]));
  const owns = (r: HistoryRecord) => !r.worldId || r.worldId === worldId;
  const matches = (r: HistoryRecord) => {
    if (scope.kind === 'operation') return r.operationId === scope.id;
    if (scope.kind === 'version') return r.revision > scope.revision;
    if (scope.kind === 'task') return r.taskId === scope.id;
    return (r.sessionId ?? (r.taskId && tasks.get(r.taskId)?.sessionId)) === scope.id;
  };
  const rows: HistoryRecord[] = [];
  let mixed = false;
  for (const row of history) {
    if (!matches(row)) continue;
    const owners = new Set(row.changes.map(owner));
    const local = owners.has(worldId);
    if (!local && !(owners.has('global') && row.worldId === worldId)) continue;
    if (!owns(row) || [...owners].some(w => w !== worldId && w !== 'global')) mixed = true;
    rows.push(row);
  }
  if (scope.kind !== 'version' && !rows.length) unavailable();
  return { rows, mixed };
}

function inverse(workspace: WorkspaceRepository, id: string, target: Subject | null, current: Subject | null): Change {
  const value = target ?? current!;
  if ('fields' in value) {
    if (!target) return { type: 'object.delete', id };
    if (!current) return { type: 'object.create', id, worldId: value.worldId, kind: kindOf(value), fields: fields(value) };
    return { type: 'object.update', id, set: fields(value), unset: Object.keys(fields(current as ContentObject)).filter(k => !value.fields[k]) };
  }
  if ('path' in value) {
    if (!target) return { type: 'resource.delete', id };
    const file = workspace.queries.resourceVersion(value.worldId, id, value.version);
    const digest = createHash('sha256');
    if (file.chunked === undefined) digest.update(Buffer.from(file.content, 'base64'));
    else {
      let offset = 0;
      while (offset < file.chunked) {
        const page = workspace.blobs.page(value.worldId, file.hash, offset);
        const bytes = Buffer.from(page.content, 'base64');
        if (!bytes.length || page.total !== file.chunked) conflict('历史原件不完整。');
        digest.update(bytes);
        offset += bytes.length;
      }
      if (offset !== file.chunked) conflict('历史原件大小不符。');
    }
    if (digest.digest('hex') !== file.hash) conflict('历史原件校验失败。');
    return {
      type: 'resource.put', id, worldId: value.worldId, path: value.path, space: value.space,
      mime: file.mime, content: file.content, ...(file.chunked !== undefined ? { blobHash: file.hash } : {}),
    };
  }
  if (!target) return { type: 'definition.delete', id };
  const { version, ...definition } = value;
  return { type: 'definition.put', definition };
}

export function recover(workspace: WorkspaceRepository, view: CollaborationView, input: unknown): RecoveryResult {
  const request = recoverySchema.parse(input);
  const { operationId, worldId, scope, selection, confirm } = request;
  const requestHash = hash(request);
  const history = workspace.history();
  const prior = history.find(row => row.operationId === operationId);
  if (prior) {
    if (!confirm || prior.recovery?.requestHash !== requestHash) throw new AppError('OPERATION_CONFLICT', '恢复操作编号已被使用，请重新预览。', 409,{reason:'recovery_reused'});
    return { revision: prior.revision, receipt: { operationId, revision: prior.revision }, items: [], warnings: [], blockers: [] };
  }

  workspace.queries.assertEditableWorld(worldId);
  const state = workspace.read(false);
  if (history.length !== state.revision || history.some((row, i) =>
    row.revision !== state.revision - i || row.baseRevision !== row.revision - 1)) {
    conflict('修改历史缺失，无法核对中间变动。');
  }
  if (scope.kind === 'version' && (scope.revision > state.revision || !scope.revision ||
      !history.some(r => r.revision === scope.revision && r.changes.some(d => owner(d) === worldId)))) unavailable();
  const { rows, mixed } = selectRows(request, history, view);
  const result: RecoveryResult = { revision: state.revision, items: [], warnings: [], blockers: [] };
  const notice=(list:string[])=>(message:string,key:string,args?:Record<string,string|number>)=>{
    if(list.includes(message))return;
    list.push(message);
    (result.notices??=[]).push({message,key,args});
  };
  const block=notice(result.blockers), warn=notice(result.warnings);
  const finish = () => {
    if (confirm && !result.receipt) conflict('恢复范围、依赖或授权已改变，请重新预览。','recovery_changed');
    return result;
  };
  const policies = new Set<Policy>();
  const sessions = new Map(view.sessions.map(s => [s.id, s]));
  const taskIds = new Set(rows.map(row => row.taskId).filter(Boolean));
  for (const row of rows) {
    const task = row.taskId && view.tasks.find(t => t.id === row.taskId);
    const session = row.sessionId ?? (task ? task.sessionId : undefined);
    policies.add((session && sessions.get(session)?.policy) || view.defaults);
  }
  const denied = (op: keyof Policy['permissions']) => [...policies].some(p => p.configured && p.permissions[op] === 'deny');
  if (denied('read')) throw new AppError('FORBIDDEN', '当前权限不能查看恢复差异。', 403,{reason:'recovery_denied'});
  if (mixed) { block('历史同时影响其他世界，无法在当前世界单独恢复。','mixed'); return finish(); }
  if (view.tasks.some(t => (taskIds.has(t.id) || scope.kind === 'session' && t.sessionId === scope.id) && ['running', 'queued'].includes(t.status))) {
    block('请先暂停相关任务，等本次保存结束后再预览。','pause'); return finish();
  }
  const protectedTarget = (target: Target) => hasActiveProtection({ operation: 'modify', key: '', target }, view.protections);
  const selectedOps = new Set(rows.map(r => r.operationId));
  const dependencies = new Set<string>();
  const selected = (id: string, fieldId?: string) => !selection || selection.some(s => s.id === id && (!s.fieldId || s.fieldId === fieldId));
  if (selection) pairedChanges(rows, selected, state, block);
  const groups = new Map<string, Step[]>();
  for (const row of rows) for (const d of row.changes) {
    if (selection && !selection.some(s => s.id === d.id)) continue;
    if (d.collection === 'worlds' || d.id.startsWith('sys.')) {
      block('世界创建、删除和系统字段请到各自的管理入口处理。','manage'); continue;
    }
    const list = groups.get(d.id) ?? [];
    list.push({ row, d }); groups.set(d.id, list);
  }
  const changes: Change[] = [];
  const refs = workspace.references();
  const definitions = new Map(state.definitions.map(d => [d.id, d]));
  const names = state.definitions.filter(d => d.marks.includes('title')).map(d => d.id);
  const describe = (value: Subject | null, key?: string): string => {
    if (!value) return '无';
    if ('path' in value) return value.path + ' · 版本 ' + value.version;
    if ('scope' in value) return value.name + ' · ' + value.type + ' · ' + text(value.constraints);
    const display = (fieldId: string) => {
      const values = value.fields[fieldId];
      if (definitions.get(fieldId)?.type === 'resource' && values?.length && values.every(isResourceLink)) {
        return values.map(v => '文件 ' + v.resource.slice(0, 8) + ' · 版本 ' + v.version).join('、');
      }
      return text(values);
    };
    if (key) return display(key);
    return Object.keys(fields(value)).map(k =>
      (definitions.get(k)?.name ?? '字段 ' + k.slice(0, 8)) + '「' + display(k) + '」').join('，') || '空条目';
  };
  // Annotate formatting only. Never infer a built-in label from an author's text.
  function displayValue(value:Subject|null, key?:string):DisplayPart[]|undefined{
    if(!value)return [{key:'none'}];
    if('path' in value)return [{text:value.path+' · '},{key:'fileVersion',version:value.version}];
    if('scope' in value)return undefined;
    function displayField(row:ContentObject,k:string):DisplayPart[]{
      const values=row.fields[k];
      if(!values)return [{key:'none'}];
      if(!values.length)return [{key:'emptyList'}];
      return values.flatMap<DisplayPart>((v,i)=>{
        const parts:DisplayPart[]=i?[{text:', '}]:[];
        if(definitions.get(k)?.type==='resource' && isResourceLink(v))
          return [...parts,{key:'resources'},{text:' '+v.resource.slice(0,8)+' · '},{key:'fileVersion',version:v.version}];
        if(typeof v==='boolean')return [...parts,{key:v?'yes':'no'}];
        return [...parts,v===''?{key:'emptyText'}:{text:text(v)}];
      });
    }
    if(key)return displayField(value,key);
    const keys=Object.keys(fields(value));
    if(!keys.length)return [{key:'noEntry'}];
    return keys.flatMap<DisplayPart>((k,i)=>{
      const d=definitions.get(k);
      const label=d?.marks.includes('body')?{key:'body'}:d?.marks.includes('title')?{key:'title'}:d?{text:d.name}:{key:'field'};
      return [...(i?[{text:', '}]:[]),label,{text:' ['},...displayField(value,k),{text:']'}];
    });
  }
  const privateFiles = new Set(refs.filter(ref => ref.kind === 'resource' && (
    protectedTarget({ kind: 'object', id: ref.ownerId }) || protectedTarget({ kind: 'field', id: ref.fieldId, objectId: ref.ownerId })
  )).map(ref => ref.targetId));
  const owners = new Map<string, string>();
  const linkFields = new Set<string>();
  for (const row of history) for (const d of row.changes) {
    if (d.collection === 'resources' || d.collection === 'objects') owners.set(d.id, owner(d));
    if (d.collection === 'definitions' && [d.before, d.after].some(v =>
      v && ['resource', 'reference'].includes((v as Definition).type))) linkFields.add(d.id);
  }
  const hiddenLink = (value: Subject | null, fieldId?: string) => {
    if (!value || !('fields' in value)) return false;
    for (const key of fieldId ? [fieldId] : Object.keys(fields(value))) {
      if (!linkFields.has(key)) continue;
      for (const item of value.fields[key] ?? []) {
        if (isResourceLink(item) && (privateFiles.has(item.resource) || owners.get(item.resource) !== worldId ||
            protectedTarget({ kind: 'resource', id: item.resource }))) return true;
        if (item && typeof item === 'object' && 'ref' in item && typeof item.ref === 'string' &&
            (owners.get(item.ref) !== worldId || protectedTarget({ kind: 'object', id: item.ref }))) return true;
      }
    }
    return false;
  };
  for (const [id, steps] of groups) {
    const first = steps[0]!; // newest first
    const collection = first.d.collection;
    if (collection === 'worlds') continue;
    const whole = collection !== 'objects' || steps.some(s => !s.d.before || !s.d.after);
    const current = state[collection].find(x => x.id === id) ?? null;
    const keys = whole ? [undefined] : [...new Set(steps.flatMap(s => changedFields(s.d)))];
    const set: Record<string, unknown[]> = {}, unset: string[] = [];
    for (const fieldId of keys) {
      if (!selected(id, fieldId)) continue;
      const affected = fieldId ? steps.filter(s => changedFields(s.d).includes(fieldId)) : steps;
      const desired = affected.at(-1)!.d.before as Subject | null, expected = affected[0]!.d.after as Subject | null;
      const kind = collection === 'objects' ? 'object' : collection === 'definitions' ? 'definition' : 'resource';
      if ([current, desired].some(v => hiddenLink(v, fieldId))) {
        block('部分引用受保护或不属于当前世界，请先核对引用。','unavailableRef');
        result.items.push({ id, fieldId, category:'restricted',label: '不可用的引用', state: 'blocked', before: '不可用', after: '不可用' });
        continue;
      }
      const protectedFields = (v: Subject | null) => v && 'fields' in v && Object.keys(fields(v)).some(k => protectedTarget({ kind: 'field', id: k, objectId: id }));
      if (privateFiles.has(id) || protectedTarget({ kind, id }) ||
          (fieldId ? protectedTarget({ kind: 'field', id: fieldId, objectId: id }) : [current, desired, expected].some(protectedFields))) {
        block('部分内容受保护，无法查看或恢复。','protected');
        result.items.push({ id, fieldId, category:'hidden',label: '受保护的内容', state: 'blocked', before: '受保护', after: '受保护' });
        continue;
      }
      const subject = current ?? desired ?? expected;
      const title = subject && 'fields' in subject && names.find(k =>
        subject.fields[k]?.length && !protectedTarget({ kind: 'field', id: k, objectId: id }));
      const name = title && subject && 'fields' in subject ? text(subject.fields[title]).slice(0, 80) : '';
      const category = fieldId ? definitions.get(fieldId)?.name ?? '字段'
        : ({ objects: '条目或关系', definitions: '字段定义', resources: '文件' })[collection];
      const label = [category, name, id.slice(0, 8)].filter(Boolean).join(' · ');
      const val = (v: Subject | null) => fieldId ? (v as ContentObject | null)?.fields[fieldId] : summary(v, state);
      const from = val(current), to = val(desired);
      const item: RecoveryResult['items'][number] = {
        id, fieldId, label, state: 'ready',
        category:fieldId ? definitions.get(fieldId)?.marks.includes('body') ? 'body'
          : definitions.get(fieldId)?.marks.includes('title') ? 'title' : undefined : collection,
        beforeDisplay:displayValue(current,fieldId),afterDisplay:displayValue(desired,fieldId), before: describe(current, fieldId), after: describe(desired, fieldId),
      };
      result.items.push(item);
      if (fieldId && !current) { item.state = 'blocked'; block(label + ' 所属条目已删除。','deleted',{label}); continue; }
      if (same(from, to)) { item.state = 'unchanged'; continue; }
      const later = history.filter(r => r.revision > affected.at(-1)!.row.revision && !selectedOps.has(r.operationId));
      const touched = later.some(r => r.changes.some(d => d.id === id && (!fieldId || !d.before || !d.after || changedFields(d).includes(fieldId))));
      if (!same(from, val(expected)) || touched) {
        item.state = 'blocked'; block(label + ' 后来又被修改，请缩小范围或手动处理。','edited',{label}); continue;
      }
      const dependsOn = fieldId ? [fieldId] : desired && 'fields' in desired ? Object.keys(fields(desired)) : [];
      if (dependsOn.length && later.some(r => r.changes.some(d => d.collection === 'definitions' && dependsOn.includes(d.id)))) {
        item.state = 'blocked'; block(label + ' 的定义后来有变化，请先核对字段。','definitionChanged',{label}); continue;
      }
      for (const row of later) for (const source of row.sources ?? []) if (
        source.id === id || source.id === fieldId && (!source.objectId || source.objectId === id)) {
        const who = row.worldId === worldId ? '修订 ' + row.revision : '后续修改';
        warn(who + (source.usage === 'citation' ? ' 引用过' : ' 阅读过') + label + '，不会一并撤回。',
          source.usage==='citation'?'citedLater':'readLater',{label,revision:row.worldId===worldId?row.revision:0});
      }
      for (const task of view.tasks) {
        if (taskIds.has(task.id)) continue;
        const usage = referencedBy(task, worldId, id, fieldId);
        if (!usage) continue;
        dependencies.add(task.id + ':' + task.version);
        warn('其他任务' + usage + '过' + label + '，其记录将保留。',usage==='引用'?'citedTask':'readTask',{label});
      }
      if (desired && refs.some(ref => ref.targetId === id && (!groups.has(ref.ownerId) || !selected(ref.ownerId, ref.fieldId))))
        warn(label + ' 仍有引用，关联内容不会一并撤回。','references',{label});
      if (fieldId) {
        const values = (desired as ContentObject).fields[fieldId];
        if (values) set[fieldId] = values; else unset.push(fieldId);
      } else {
        if (collection === 'definitions' && (current as Definition | null ?? desired as Definition).scope === 'global') {
          const others = state.objects.some(o => o.worldId !== worldId && o.fields[id]);
          if (others) { block('共享字段仍被其他世界使用，请集中处理定义和值。','shared'); item.state = 'blocked'; continue; }
          warn('共享字段定义会影响所有世界，保存前将统一校验。','global');
        }
        if (!desired && refs.some(ref => ref.targetId === id && !groups.has(ref.ownerId))) {
          block(label + ' 仍被关系或字段引用，请先处理引用或同时恢复关联项。','dependent',{label}); item.state = 'blocked'; continue;
        }
        if (changes.length >= 1000) { block('单次最多恢复 1000 项修改，请先缩小选择范围。','limit'); continue; }
        try { changes.push(inverse(workspace, id, desired, current)); }
        catch (error) {
          if (!(error instanceof AppError)) throw error;
          block(label + ' 的历史版本不可用，无法恢复。','lost',{label}); item.state = 'blocked';
        }
        if (desired && 'path' in desired) warn('文件将以新版本保存原内容，旧版本仍可查看。','versioned');
      }
    }
    if (Object.keys(set).length || unset.length) changes.push({ type: 'object.update', id, set, unset });
  }
  if (selection?.some(s => !result.items.some(i => i.id === s.id && (!s.fieldId || i.fieldId === s.fieldId)))) unavailable();
  if (!changes.length || result.blockers.length) return finish();
  if (changes.length > 1000) { block('单次最多恢复 1000 项修改，请先缩小选择范围。','limit'); return finish(); }
  const command = { operationId, worldId, baseRevision: state.revision, changes };
  const metadata = { scope, requestHash, operations: rows.filter(row => row.changes.some(d =>
    selected(d.id) || d.collection === 'objects' && changedFields(d).some(k => selected(d.id, k)))).map(r => r.operationId) };
  let prepared;
  try { prepared = workspace.prepareRecovery(command, metadata); }
  catch (error) {
    if (!(error instanceof AppError || error instanceof z.ZodError)) throw error;
    block('恢复后关系端点、字段定义、字段值或资源版本无法配套，请核对引用并同时选择关联项。','invalid');
    return finish();
  }
  if (!('command' in prepared)) return conflict('操作已变更，请重新预览。','recovery_changed');
  for (const d of prepared.changes) {
    const reviewed = result.items.filter(i => i.id === d.id && i.state === 'ready');
    if (!reviewed.length || owner(d) !== worldId && owner(d) !== 'global' ||
      d.collection === 'objects' && d.before && d.after && !reviewed.some(i => !i.fieldId) &&
        changedFields(d).some(fid => !reviewed.some(i => i.fieldId === fid))) {
      block('恢复会额外改动未选中的关联内容，请先处理依赖。','extra'); return finish();
    }
  }
  const task: AgentTask = { id: operationId, sessionId: operationId, title: '恢复', intent: 'change', command,
    reads: [], status: 'waiting', step: '', version: 0, grants: [], needed: [], createdAt: '', updatedAt: '' };
  const required = requirements(task, prepared.changes, state, prepared.state);
  for (const permission of required) {
    if (hasActiveProtection(permission, view.protections)) block('关联内容受保护，无法恢复。','linkedProtected');
    if (denied(permission.operation)) block('当前权限禁止此次恢复涉及的操作。','forbidden');
  }
  if (result.blockers.length) return finish();
  const token = createHmac('sha256', signingKey(workspace)).update(canonical({
    command, scope, selection, operations: metadata.operations, protections: view.protections, policies: [...policies], dependencies: [...dependencies],
  })).digest('hex');
  if (!confirm) return { ...result, token };
  if (confirm !== token) conflict('恢复预览已过期，请重新核对。','recovery_stale');
  const receipt = workspace.commit(prepared);
  return { ...result, receipt, revision: receipt.revision };
}
