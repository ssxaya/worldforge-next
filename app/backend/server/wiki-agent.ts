import { promptText } from './prompts.ts';
import {wikiScope} from '../core/authorization.ts';
import { BatchError,compileBatch } from './wiki-batch.ts';
import {compileSpace} from './agent-space.ts';
import { batchInput,identityInput,spaceInput } from '../core/composite-input.ts';
import { compileIdentity } from './wiki-identity.ts';
import { compositeInput, compileComposite, selectComposite } from './wiki-composite.ts';
import { canonical } from '../core/model.ts';
import type { WikiEditProposal } from '../../contracts/world-agent.ts';
import { queryWiki, type wikiQueryInput } from './wiki-query.ts';
import { proposeRevision, revisionInput } from './wiki-revision.ts';
import { tool } from '@openai/agents-core';
import { z } from 'zod';
import { bodyRefs, encodeText, isFolder, kindOf, newObject, resourceText, saveEntry, titleOf, valuesFor } from '../../client/wiki.ts';
import type { AgentTask, Target } from '../../contracts/collaboration.ts';
import type { ContentObject, WorkspaceState } from '../../contracts/workspace.ts';
import type { WikiMatch, WikiProposal, WorldEvidence } from '../../contracts/world-agent.ts';
import { AppError } from '../core/errors.ts';
import { objectVersion } from '../core/model.ts';
import { unavailable } from './read-version.ts';
import type { WorkspaceRepository } from './workspace.ts';

const proposal = z.strictObject({
  targetId: z.uuid().nullable(), title: z.string().trim().min(1).max(160), append: z.string().trim().max(4000),
  fields: z.array(z.strictObject({ name: z.string().trim().min(1).max(100), value: z.string().trim().min(1).max(1000) })).max(8),
  relation: z.strictObject({ name: z.string().trim().min(1).max(100), otherId: z.uuid(), direction: z.enum(['in','out']) }).nullable(),
  basis: z.enum(['source','user','inference','creation']), reason: z.string().trim().min(1).max(600), sourceIds: z.array(z.uuid()).max(12),
});
const editInput = compositeInput.extend({basis:proposal.shape.basis,reason:proposal.shape.reason});
const identityTool = identityInput.extend({basis:proposal.shape.basis,reason:proposal.shape.reason});
const spaceTool=spaceInput.extend({basis:proposal.shape.basis,reason:proposal.shape.reason});
const inspectTool=z.strictObject({area:z.enum(['files','history','graph']),query:z.string().max(200),
  ids:z.array(z.uuid()).max(12),offset:z.int().nonnegative()});
const batchTool=batchInput.extend({basis:proposal.shape.basis,reason:proposal.shape.reason,mode:z.enum(['append','finish','replace'])});
function compilePlan(repo:WorkspaceRepository,state:WorkspaceState,worldId:string,input:WikiEditProposal['input'],
  allow:(t:Target)=>boolean,evidence:WorldEvidence[],seed:string,selected?:string[]) {
  if (input.action==='space') return compileSpace(repo,state,worldId,input,allow,seed);
  if (input.action==='batch') return compileBatch(repo,state,worldId,input,allow,evidence,seed,selected);
  if (input.action==='identity') return compileIdentity(repo,state,worldId,input,allow,seed);
  return compileComposite(repo,state,worldId,input,allow,evidence,seed);
}
const reject = (message: string) => JSON.stringify({ status: 'unavailable', message });
const stale = () => new AppError('VERSION_CONFLICT', 'Wiki 或依据已有变化，请按最新内容重新提议。', 409);
function endpoints(state: WorkspaceState, row: ContentObject, mark: 'source' | 'target') {
  return valuesFor(state, row, mark).flatMap(v => v && typeof v === 'object' && 'ref' in v ? [String(v.ref)] : []);
}

export function wikiAccess(repo: WorkspaceRepository, worldId: string, task: AgentTask,
  allow: (targets: Target[], scope: string, snapshot: WorkspaceState, probe?: boolean) => boolean) {
  const state = repo.read(false);
  const local = state.objects.filter(o => o.worldId === worldId);
  const rows = new Map(local.map(o => [o.id, o]));
  const relations = local.filter(o => kindOf(o) === 'relation').map(o =>
    ({ row: o, from: endpoints(state, o, 'source'), to: endpoints(state, o, 'target') }));
  const issued = new Map<string, Target>();
  const matches = new Map<string, WikiMatch>();
  let wiki: WikiProposal | undefined;
  let edit: WikiEditProposal | undefined;
  let historyHits:{revision:number;operationId:string}[]|undefined,graphIds:string[]|undefined;
  const files=new Map<string,number>();
  function inspect({area,query,ids,offset}:z.infer<typeof inspectTool>) {
    const probe=(t:Target)=>allow([t],wikiScope(state.revision),state,true);
    if(area==='files'){
      const list=state.resources.filter(r=>r.worldId===worldId&&r.space&&r.path.includes(query)&&(!ids.length||ids.includes(r.id))
        &&probe({kind:'resource',id:r.id})&&repo.queries.resourceReferenceOwners(worldId,r.id).every(id=>probe({kind:'object',id})));
      const entries=list.slice(offset,offset+12).map(r=>{
        if(!readable({kind:'resource',id:r.id}))throw stale();
        for(const id of repo.queries.resourceReferenceOwners(worldId,r.id))if(!readable({kind:'object',id}))throw stale();
        files.set(r.id,r.version);
        return {id:r.id,path:r.path,version:r.version};
      });
      return JSON.stringify({entries,next:list.length>offset+12?offset+12:null,scope:promptText('wiki.feedback','agent70_0')});
    }
    if(!ids.length || ids.some(id=>!matches.has(id)&&!files.has(id)))return reject(promptText('wiki.feedback','agent72_0'));
    if(area==='graph'){
      if(ids.some(id=>!matches.has(id)))return reject(promptText('wiki.feedback','agent74_0'));
      graphIds=ids;
      return JSON.stringify({status:promptText('wiki.feedback','agent76_0')});
    }
    const records=repo.history().filter(r=>r.worldId===worldId&&r.changes.some(c=>ids.includes(c.id)));
    const page=records.slice(offset,offset+8).map(({revision,operationId,actor,createdAt,changes})=>({
      revision,operationId,actor,createdAt,affected:changes.filter(c=>ids.includes(c.id)).map(c=>c.id),
    }));
    historyHits=page.map(({revision,operationId})=>({revision,operationId}));
    return JSON.stringify({page,next:records.length>offset+8?offset+8:null});
  }
  let pending:z.infer<typeof batchTool>|undefined;
  function batch(part:z.infer<typeof batchTool>,evidence:WorldEvidence[]) {
    const prior=part.mode==='replace'?undefined:pending;
    if (prior && (prior.basis!==part.basis || prior.definition&&part.definition || prior.fill&&part.fill || prior.template&&part.template))
      return reject(promptText('wiki.feedback','agent89_0'));
    const next=batchTool.parse({...part,template:part.template??prior?.template??null,edits:[...prior?.edits??[],...part.edits],
      identities:[...prior?.identities??[],...part.identities],definition:part.definition??prior?.definition??null,
      fill:part.fill??prior?.fill??null});
    pending=next;
    if (next.mode==='append') return JSON.stringify({status:'pending',count:next.edits.length+next.identities.length});
    const {mode,...complete}=next;
    const reply=compose(complete,evidence);
    if (edit) pending=undefined;
    return reply;
  }
  function compose({basis,reason,...input}:z.infer<typeof editInput>|z.infer<typeof identityTool>|z.infer<typeof spaceTool>|Omit<z.infer<typeof batchTool>,'mode'>, evidence:WorldEvidence[]) {
    if (wiki || wikiRevision || edit) return reject(promptText('wiki.feedback','agent101_0'));
    if (pending && input.action!=='batch') return reject(promptText('wiki.feedback','agent102_1'));
    if (input.action==='batch' && [...input.edits,...input.identities].some(a=>a.targetId&&!matches.has(a.targetId)))
      return reject(promptText('wiki.feedback','agent104_0'));
    if (input.action==='space'&&input.targetId&&files.get(input.targetId)!==input.version) return reject(promptText('wiki.feedback','agent105_1'));
    if (input.action!=='space' && input.targetId && !matches.has(input.targetId)) return reject(promptText('wiki.feedback','agent106_1'));
    if (basis === 'source' && !evidence.length) return reject(promptText('wiki.feedback','agent107_1'));
    if ((basis === 'creation' || basis === 'inference') && !['expand','create'].includes(task.policy?.contribution ?? ''))
      return reject(promptText('wiki.feedback','agent109_0'));
    try {
      const plan = compilePlan(repo,state,worldId,input,readable,evidence,task.id);
      if (!plan.items.length || plan.reads.some(t=>!readable(t))) return reject(promptText('wiki.feedback','agent112_0'));
      const notes='notes' in plan && Array.isArray(plan.notes) ? plan.notes as string[] : undefined;
      edit = {revision:state.revision,entryId:plan.entryId,title:plan.title,items:plan.items,input,basis,reason,...(notes?{notes}:{})};
      return JSON.stringify({status:'proposed',count:plan.items.length,items:plan.items.slice(0,12),exceptions:notes?.length,notes:notes?.slice(0,12)});
    } catch (error) {
      if (error instanceof AppError && error.code === 'PERMISSION_REQUIRED') throw error;
      if (error instanceof BatchError) return reject(error.message);
      if (input.action==='identity') return reject(promptText('wiki.feedback','agent119_1'));
      return reject(promptText('wiki.feedback','agent120_0'));
    }
  }
  let wikiRevision: ReturnType<typeof proposeRevision> | undefined;
  function revise(input: z.infer<typeof revisionInput>, evidence: WorldEvidence[]) {
    if (wiki || wikiRevision || edit) return reject(promptText('wiki.feedback','agent101_0'));
    const row = rows.get(input.targetId);
    if (!row || !matches.has(input.targetId) || !bodyRefs(state,row).some(r => r.resource === input.resourceId) ||
      !readable({kind:'resource',id:input.resourceId})) return reject(promptText('wiki.feedback','agent128_1'));
    try {
      wikiRevision = proposeRevision(repo,state,worldId,task,input,evidence);
      return JSON.stringify({status:'proposed'});
    } catch (e) {
      return reject(e instanceof AppError && e.code==='MODEL_INVALID' ? e.message : promptText('wiki.feedback','agent133_0'));
    }
  }
  function readable(target: Target) {
    const key = target.kind + ':' + target.id;
    if (issued.has(key)) return true;
    if (!allow([target], wikiScope(state.revision), state)) return false;
    issued.set(key, target);
    return true;
  }
  function verify() {
    if (!issued.size && !wiki && !edit) return;
    if (repo.queries.revision() !== state.revision) throw stale();
    if (!allow([...issued.values()], wikiScope(state.revision), state)) throw new AppError('PERMISSION_REQUIRED', 'Wiki 读取权限已变化。', 403);
  }
  function summary(o: ContentObject, explicit = false) {
    if (!readable({ kind: 'object', id: o.id })) return;
    const item = { id: o.id, version: objectVersion(o), title: titleOf(state, o).slice(0, 200),
      explicit: explicit || !!matches.get(o.id)?.explicit };
    matches.set(o.id, item);
    return item;
  }
  function describe(o: ContentObject, explicit: boolean) {
    const item = summary(o, explicit);
    if (!item) return [];
    const fields = state.definitions.filter(d => !d.system && d.id in o.fields &&
      ['text','choice','boolean','number'].includes(d.type)).slice(0, 16).map(d => ({
        name: d.name, type: d.type, comment: d.comment?.slice(0, 160),
        values: o.fields[d.id]!.slice(0, 5).map(v => String(v).slice(0, 300)),
      }));
    const related = relations.filter(r => r.row.id === o.id || r.from.includes(o.id) || r.to.includes(o.id)).slice(0, 6)
      .flatMap(r => {
        if (!readable({ kind: 'object', id: r.row.id })) return [];
        const ends = (ids: string[]) => ids.slice(0, 6).flatMap(id => {
          const end = rows.get(id);
          return end && readable({ kind: 'object', id }) ? [{ id, title: titleOf(state, end).slice(0, 160) }] : [];
        });
        return [{ title: titleOf(state, r.row).slice(0, 160), from: ends(r.from), to: ends(r.to) }];
      });
    const bodies = bodyRefs(state, o).slice(0, 4).flatMap(ref =>
      state.resources.some(r => r.worldId === worldId && r.id === ref.resource) && readable({ kind: 'resource', id: ref.resource })
        ? [{ resourceId: ref.resource, version: ref.version }] : []);
    return [{ ...item, kind: kindOf(o), fields, relations: related, bodies }];
  }
  function reference({ id, version }: { id: string; version: number }) {
    const o = rows.get(id);
    if (!o) throw new AppError('NOT_FOUND', '当前世界没有此引用条目。', 404);
    if (objectVersion(o) !== version) throw stale();
    return describe(o, true);
  }
  function query(input: z.infer<typeof wikiQueryInput>) {
    const page = queryWiki(state,worldId,input,t => allow([t],wikiScope(state.revision),state,true));
    for (const target of page.reads) if (!readable(target))
      throw new AppError('PERMISSION_REQUIRED','读取权限已变化，请重新确认。',403);
    const matches = page.rows.flatMap(row => summary(row) ?? []);
    verify();
    return { matches, next:page.next, partial:page.partial, details:page.details };
  }
  function search(query: string) {
    const key = query.toLowerCase();
    const found = local.map(o => ({ o, name: titleOf(state, o).toLowerCase() })).filter(i => i.name.includes(key))
      .sort((a,b) => Number(b.name === key) - Number(a.name === key)).slice(0, 4);
    return JSON.stringify({ status: 'ok', matches: found.flatMap(i => describe(i.o, false)) });
  }
  function propose(input: z.infer<typeof proposal>, evidence: WorldEvidence[]) {
    if (wiki || wikiRevision || edit) return reject(promptText('wiki.feedback','agent101_0'));
    const { targetId, title, append, basis, reason, sourceIds, relation } = input;
    const target = targetId ? rows.get(targetId) : undefined;
    if (targetId && (!target || !matches.has(targetId) || kindOf(target) !== 'entry' || isFolder(state, target) ||
      titleOf(state, target) !== title)) return reject(promptText('wiki.feedback','agent202_0'));
    const duplicate = !target && local.find(o => titleOf(state, o).trim().toLowerCase() === title.toLowerCase());
    if (duplicate && !readable({ kind: 'object', id: duplicate.id })) return reject(promptText('wiki.feedback','agent204_1'));
    if (duplicate) return reject(promptText('wiki.feedback','agent205_0'));
    if ((basis === 'source' && !sourceIds.length) || sourceIds.some(id => !evidence.some(e => e.resourceId === id)))
      return reject(promptText('wiki.feedback','agent207_0'));
    if (basis === 'creation' && !['create','expand'].includes(task.policy?.contribution ?? ''))
      return reject(promptText('wiki.feedback','agent209_0'));
    if (target && !append && !input.fields.length && !relation) return reject(promptText('wiki.feedback','agent210_0'));
    if (target && append && bodyRefs(state, target).length > 1) return reject(promptText('wiki.feedback','agent211_0'));
    if (target && append) {
      const ref = bodyRefs(state, target)[0];
      if (ref && (!state.resources.some(r => r.id === ref.resource && r.worldId === worldId) || !readable({ kind: 'resource', id: ref.resource }))) return reject(promptText('wiki.feedback','agent214_1'));
    }
    const fields: WikiProposal['fields'] = [];
    for (const field of input.fields) {
      const defs = state.definitions.filter(d => (d.scope === worldId || d.scope === 'global') && !d.system &&
        d.name === field.name && d.type === 'text' && d.marks.every(m => m === 'summary' || m === 'classification'));
      const d = defs[0];
      if (!d || defs.length !== 1 || fields.some(f => f.id === d.id) || !readable({ kind: 'definition', id: d.id }))
        return reject(promptText('wiki.feedback','agent222_0'));
      const old = target?.fields[d.id] ?? [];
      if (old.length > 1 || String(old[0] ?? '').length > 1000) return reject(promptText('wiki.feedback','agent224_1'));
      fields.push({ ...field, id: d.id, previous: old[0] as string | undefined });
    }
    const other = relation && matches.get(relation.otherId);
    if (relation && (!other || relation.otherId === targetId || kindOf(rows.get(relation.otherId)!) !== 'entry'))
      return reject(promptText('wiki.feedback','agent229_0'));
    wiki = { revision: state.revision, targetId, title, append, fields, basis, reason, sourceIds,
      ...(relation && other ? { relation: { ...relation, otherTitle: other.title } } : {}) };
    return JSON.stringify({ status: 'proposed' });
  }
  return { reference, verify, query, inspect, batch, compose, search, propose, revise, result: () => ({ ...(historyHits?{historyHits}:{}),...(graphIds?{graphIds}:{}), ...(matches.size ? { matches: [...matches.values()] } : {}),
    ...(edit ? {edit,wikiReads:[...issued.values()]} : {}),
    ...(wikiRevision ? { wikiRevision, wikiReads: [...issued.values()] } : {}),
    ...(wiki ? { wiki, wikiReads: [...issued.values()] } : {}) }) };
}

export function prepareWikiEdit(repo: WorkspaceRepository, parent: AgentTask, operationId: string, selectedItems?:string[]) {
  const work = parent.worldAgent;
  const reply = work?.executor === 'agents-sdk-v1' && work.reply;
  const p = reply && reply.wiki;
  if (reply && reply.edit && !p && work?.executor === 'agents-sdk-v1' && !work.request.searchOnly &&
      work.request.delivery !== 'read' && parent.status === 'completed') {
    const {worldId} = work.request;
    repo.queries.assertEditableWorld(worldId);
    const state = repo.read(false);
    const edit = reply.edit;
    if (edit.revision !== state.revision) throw stale();
    const ids = new Set(selectedItems ?? edit.items.map(i=>i.id));
    const expected = edit.items.filter(i => ids.has(i.id));
    if (!ids.size || expected.length !== ids.size || selectedItems && ids.size !== selectedItems.length)
      throw new AppError('MODEL_INVALID','请选择当前提案中不重复的修改。',422);
    const reads:Target[] = [...reply.wikiReads ?? []];
    const allow = (target:Target) => reads.some(t=>t.kind === target.kind && t.id === target.id);
    const input = selectedItems && 'bodies' in edit.input ? selectComposite(edit.input,selectedItems,state,worldId) : edit.input;
    const plan = compilePlan(repo,state,worldId,input,allow,reply.evidence,parent.id,selectedItems);
    if (edit.input.action!=='batch' && plan.entryId !== edit.entryId || canonical(plan.items) !== canonical(expected) || plan.reads.some(t=>!allow(t)))
      throw new AppError('OPERATION_CONFLICT','选择与试算结果不一致，请重新准备。',409);
    const ranges = reply.evidence.map(({worldId:world,resourceId,version,start,end}) => {
      if (world !== worldId || !state.resources.some(r => r.worldId === world && r.id === resourceId && r.version === version)) throw stale();
      if (!allow({kind:'resource',id:resourceId})) reads.push({kind:'resource',id:resourceId});
      return {resourceId,version,start,end,cited:edit.basis === 'source' || ('bodies' in input ? input.bodies : input.action==='batch'?input.edits.flatMap(a=>a.bodies):[]).some(b =>
        b.resourceId === resourceId && b.version === version && start <= b.start && end >= b.end)};
    });
    const command = { ...plan.command, operationId };
    repo.prepare(command,{actor:'agent',taskId:operationId},input.action==='space'?input.targetId??undefined:undefined);
    return {command,reads,wikiEdit:{proposalId:parent.id,worldId,entryId:plan.entryId,selectedItems,ranges,
      sourceIds:[...new Set(ranges.filter(r=>r.cited).map(r=>r.resourceId))]}};
  }
  if (selectedItems) throw new AppError('TASK_STATE','此提案不支持组合选择。',409);
  if (work?.executor !== 'agents-sdk-v1' || work.request.searchOnly || work.request.delivery === 'read' || !reply || !p || parent.status !== 'completed') throw new AppError('TASK_STATE', '没有可采纳的 Wiki 修改。', 409);
  const { worldId } = work.request;
  repo.queries.assertEditableWorld(worldId);
  const state = repo.read(false);
  if (state.revision !== p.revision) throw stale();
  const reads: Target[] = [...reply.wikiReads ?? []];
  for (const e of reply.evidence) {
    if (!reads.some(t => t.kind === 'resource' && t.id === e.resourceId)) reads.push({ kind: 'resource', id: e.resourceId });
  }
  const fields = Object.fromEntries(p.fields.map(f => [f.id, [f.value]]));
  const build = () => {
    if (!p.targetId) {
      const created = newObject(state, worldId, p.title, 'entry', [], [], false, undefined, undefined, fields);
      for (const c of created.command.changes) if (c.type === 'resource.put') c.content = encodeText(p.append);
      return created;
    }
    const row = state.objects.find(o => o.id === p.targetId && o.worldId === worldId);
    if (!row) throw stale();
    const set = Object.fromEntries(Object.entries(row.fields).filter(([id]) => !id.startsWith('sys.')));
    const bodies = [];
    if (p.append) {
      const ref = bodyRefs(state, row)[0];
      if (!ref) bodies.push({ text: p.append });
      else {
        const file = state.resources.find(r => r.id === ref.resource && r.worldId === worldId);
        if (!file || file.space !== false || file.version !== ref.version || !/\.md$/i.test(file.path) ||
            repo.queries.resourceReferenceOwners(worldId, file.id).some(id => id !== row.id))
          throw new AppError('VERSION_CONFLICT', '仅能追加独立、当前版本的 Wiki Markdown 正文。', 409);
        const saved = repo.queries.resourceVersion(worldId, file.id, ref.version);
        const text = resourceText({ ...state, resourceVersions: [saved] }, file.id, ref.version);
        bodies.push({ fieldId: ref.fieldId, resourceId: file.id, sourceVersion: ref.version, text: text ? text + '\n\n' + p.append : p.append });
      }
    }
    const command = saveEntry(state, row, { ...set, ...fields }, bodies);
    for (const c of command.changes) if (c.type === 'object.update') {
      c.set = Object.fromEntries(Object.entries(c.set ?? {}).filter(([id, value]) => JSON.stringify(value) !== JSON.stringify(row.fields[id])));
      c.unset = [];
    }
    command.changes = command.changes.filter(c => c.type !== 'object.update' || Object.keys(c.set ?? {}).length);
    return { id: row.id, command };
  };
  const { id, command } = build();
  if (p.relation) {
    const ends = [id, p.relation.otherId];
    if (p.relation.direction === 'in') ends.reverse();
    command.changes.push(...newObject(state, worldId, p.relation.name, 'relation', [ends[0]!], [ends[1]!]).command.changes);
  }
  if (!command.changes.length) throw new AppError('TASK_STATE', '内容已一致。', 409);
  return { command: { ...command, operationId }, reads,
    wikiEdit: { proposalId: parent.id, worldId, entryId: id, sourceIds: p.sourceIds } };
}

export function wikiTools(getWiki: () => ReturnType<typeof wikiAccess>, evidence: () => WorldEvidence[], searchOnly = false) {
  const search = tool({
    name: 'search_wiki', description: promptText('wiki.tools','search_wiki'),
    parameters: z.strictObject({ query: z.string().trim().min(1).max(160) }), errorFunction: unavailable,
    execute: ({ query }) => getWiki().search(query),
  });
  const inspect=tool({name:'inspect_world',description:promptText('wiki.tools','inspect_world'),
    parameters:inspectTool,errorFunction:unavailable,execute:input=>getWiki().inspect(input)});
  if (searchOnly) return [search,inspect];
  return [search,inspect,tool({
    name:'propose_space',description:promptText('wiki.tools','propose_space'),
    parameters:spaceTool,errorFunction:unavailable,execute:input=>getWiki().compose(input,evidence()),
  }),tool({
    name:'propose_batch',description:promptText('wiki.tools','propose_batch'),
    parameters:batchTool,errorFunction:unavailable,execute:input=>getWiki().batch(input,evidence()),
  }), tool({
    name:'propose_identity',description:promptText('wiki.tools','propose_identity'),
    parameters:identityTool,errorFunction:unavailable,execute:input=>getWiki().compose(input,evidence()),
  }), tool({
    name:'propose_wiki_edit',description:promptText('wiki.tools','propose_wiki_edit'),
    parameters:editInput, errorFunction:unavailable,execute:input => getWiki().compose(input,evidence()),
  }), tool({
    name: 'propose_wiki_revision', description: promptText('wiki.tools','propose_wiki_revision'),
    parameters: revisionInput, errorFunction: unavailable, execute: input => getWiki().revise(input,evidence()),
  }), tool({
    name: 'propose_wiki', description: promptText('wiki.tools','propose_wiki'),
    parameters: proposal, errorFunction: unavailable,
    execute: input => getWiki().propose(input, evidence()),
  })];
}
