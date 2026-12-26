import { promptText } from './prompts.ts';
import type { CreationBatches } from './creation-batches.ts';
import type { SpaceReading } from './space-reading.ts';
import { AppError } from '../core/errors.ts';
import { bodyRefs, resourceText, textResourceKind, titleOf, valuesFor } from '../../client/wiki.ts';
import type { AgentTask, Target } from '../../contracts/collaboration.ts';
import type { CreationConversation, CreationReply, CreationRequest } from '../../contracts/creation-chat.ts';
import { user, type AgentInputItem, type Model } from '@openai/agents-core';
import type { ResourceVersion, WorkspaceState } from '../../contracts/workspace.ts';
import type { WorkspaceReads } from './workspace-reads.ts';
import { askCreationAgent } from './creation-agent.ts';
import { assertCreationBaseline, creationBaseline } from './creation-baseline.ts';

const maxContext = 80_000;
function current(queries: WorkspaceReads, request: CreationRequest) {
  queries.assertEditableWorld(request.worldId);
  const detail = queries.entry(request.worldId, request.worldId,true);
  const state: WorkspaceState = {
    revision: detail.revision, worlds: [], objects: [detail.object], definitions: detail.definitions,
    resources: detail.resources, resourceVersions: detail.versions.map(version => ({ ...version, content: '' })),
  };
  const body = bodyRefs(state, detail.object)[0];
  return { state, root: detail.object, body };
}

export function creationTargets(queries: WorkspaceReads, request: CreationRequest) {
  const { state, body, root } = current(queries, request);
  const sources = new Set<string>();
  if (body && state.resources.find(item => item.id === body.resource)?.worldId === request.worldId) sources.add(body.resource);
  for (const quote of request.quotes) {
    if (quote.worldId !== request.worldId) throw new AppError('MODEL_SCOPE', '只能引用当前世界的资料。', 422);
    queries.checkResourceVersion(quote.worldId, quote.resourceId, quote.version);
    sources.add(quote.resourceId);
  }
  const entries = queries.directory(request.worldId).entries.filter(item => item.kind !== 'world' && !item.folder);
  const explicit = (request.entryIds ?? []).map(id => {
    const entry = entries.find(item => item.id === id);
    if (!entry) throw new AppError('NOT_FOUND', '当前世界没有此引用条目。', 404);
    return entry;
  });
  const structure = [...new Map([...explicit, ...entries].map(item => [item.id, item])).values()].slice(0, 24);
  const owners = [...sources].flatMap(id => queries.resourceReferenceOwners(request.worldId, id));
  const ids = new Set([request.worldId, ...structure.map(item => item.id), ...owners]);
  return { reads: [...Array.from(ids, id => ({ kind: 'object' as const, id })),
    ...[...sources].map(id => ({ kind: 'resource' as const, id }))] satisfies Target[], creationBaseline: creationBaseline({ ...state, object: root }) };
}

export function creationContext(queries: WorkspaceReads, task: AgentTask, request: CreationConversation, indexed = false) {
  const { state, root, body } = current(queries, request);
  assertCreationBaseline(task, { definitions: state.definitions, object: root });
  function read(id: string, version: number): ResourceVersion {
    if (!task.reads.some(target => target.kind === 'resource' && target.id === id)) {
      throw new AppError('VERSION_CONFLICT', '蓝图正文引用已经改变，请重新发起任务。', 409);
    }
    return queries.resourceVersion(request.worldId, id, version);
  }
  function decode(saved: ResourceVersion, path: string) {
    if (textResourceKind(path, saved.mime)) {
      try { return resourceText({ ...state, resourceVersions: [saved] }, saved.id, saved.version); } catch { /* Keep the original bytes local. */ }
    }
    throw new AppError('MODEL_SOURCE_FORMAT', '引用只有可读取的文字或 Markdown 才可发送给模型，原件仍保存在空间。', 422);
  }
  let blueprint = '';
  let canEdit = !body;
  if (body) {
    const file = state.resources.find(item => item.id === body.resource);
    if (file?.worldId === request.worldId) {
      const saved = read(body.resource, body.version);
      try { blueprint = decode(saved, file.path); canEdit = true; }
      catch (error) { if (!(error instanceof AppError && error.code === 'MODEL_SOURCE_FORMAT')) throw error; }
    }
  }
  const quotes = indexed ? [] : request.quotes.map(quote => {
    const saved = read(quote.resourceId, quote.version);
    const file = state.resources.find(item => item.id === quote.resourceId);
    const text = decode(saved, file?.path ?? queries.resourcePath(request.worldId, quote.resourceId) ?? '');
    if (quote.end !== undefined && quote.end > text.length) throw new AppError('MODEL_SOURCE_RANGE', '引用选区超出了所选资源版本，请重新引用。', 422);
    return { path: file?.path ?? queries.resourcePath(request.worldId, quote.resourceId) ?? '引用资料', version: saved.version, text: text.slice(quote.start ?? 0, quote.end) };
  });
  const entries = queries.directory(request.worldId).entries;
  const allowed = new Set(task.reads.filter(item => item.kind === 'object').map(item => item.id));
  const names = new Map(entries.filter(item => allowed.has(item.id)).map(item => [item.id, item.title]));
  const structure = entries.filter(item => item.kind !== 'world' && allowed.has(item.id)).map(item => {
    // This projection only needs the authorized object's fields. Definitions are already in the root snapshot.
    const object=queries.ownedObject(request.worldId,item.id);
    if(!object) throw new AppError('VERSION_CONFLICT','条目已变化，请重新读取。',409);
    const fields=[];
    let partial=false;
    for(const field of state.definitions) {
      const values=object.fields[field.id];
      if(field.system || field.marks.length || !values?.length) continue;
      if(!['text','choice','number','boolean'].includes(field.type)) {partial=true;continue;}
      for(const value of values){
        if(fields.length>=4) {partial=true;break;}
        if(typeof value!=='string' && typeof value!=='number' && typeof value!=='boolean') continue;
        const truncated=typeof value==='string' && value.length>180;
        fields.push({fieldId:field.id,name:field.name,type:field.type,scope:field.scope==='global'?'global':'world',
          count:values.length,truncated,value:typeof value==='string'?value.slice(0,180):value});
        if(truncated) partial=true;
      }
    }
    const endpoints=(mark:'source'|'target')=>{
      const refs=valuesFor(state,object,mark);
      const shown=refs.flatMap(value=>{
        const ref=(value as {ref?:string})?.ref;
        const name=ref && names.get(ref);
        return name?[name]:[];
      }).slice(0,4);
      if(shown.length!==refs.length) partial=true;
      return shown;
    };
    const links=item.kind==='relation'?{from:endpoints('source'),to:endpoints('target')}:{};
    return { ...(item.kind === 'entry' ? { id:item.id }:{}), title:item.title,kind:item.kind,fields,...links,partial };
  });
  const structureCoverage={included:structure.length,partial:structure.some(item=>item.partial) ||
    entries.some(item=>item.kind!=='world'&&!item.folder&&!allowed.has(item.id))};
  if (!request.phase && blueprint.length + JSON.stringify(structure).length + quotes.reduce((length, quote) => length + quote.text.length, 0) > maxContext) {
    const materials = quotes.map(quote => quote.path.split('/').at(-1)).join('、');
    throw new AppError('MODEL_CONTEXT_SIZE', `本轮材料超过 80,000 字符，模型尚未分析${materials ? '：' + materials : '当前草案'}。请从右侧分批选文件或引用较短的原文片段后重新发送。`, 422);
  }
  return {
    content: { world: titleOf(state, root), blueprint, quotes, structure, structureCoverage, ...(body && !canEdit ? { note: promptText('creation.validation','work100_0') } : {}) },
    revision: state.revision, canEdit,
  };
}

type Context = ReturnType<typeof creationContext>['content'];

export function validateDraft(reply: CreationReply, request: CreationConversation, context: Context, reading?: SpaceReading, partial = false) {
  const entries = reply.structure?.entries ?? [];
  if (!partial && !reply.assessment) throw new Error(promptText('creation.validation','work109_0'));
  if (request.phase === 'foundation' && (!partial && (!reply.blueprint?.trim() || !entries.length) || entries.some(entry => !entry.concept))) {
    throw new Error(promptText('creation.validation','work111_0'));
  }
  const keys = new Set(entries.map(entry => entry.key));
  const existingIds = entries.flatMap(entry => entry.existingId ? [entry.existingId] : []);
  const newTitles = entries.filter(entry => !entry.existingId).map(entry => entry.title);
  if (keys.size !== entries.length || new Set(existingIds).size !== existingIds.length) throw new Error(promptText('creation.validation','work116_0'));
  if (new Set(newTitles).size !== newTitles.length) throw new Error(promptText('creation.validation','work117_0'));
  for (const entry of entries) {
    const fields = [...entry.concept ? ['概念类型'] : [], ...entry.fields?.map(field=>field.name) ?? []];
    if (new Set(fields).size !== fields.length) throw new Error(promptText('creation.validation','work120_0'));
    if (entry.existingId && (!context.structure.some(item => item.id === entry.existingId && item.title === entry.title) || entry.body)) {
      throw new Error(promptText('creation.validation','work122_0'));
    }
    if (!entry.existingId && context.structure.some(item => item.kind === 'entry' && item.title === entry.title)) {
      throw new Error(promptText('creation.validation','work125_0'));
    }
  }
  const relations = reply.structure?.relations ?? [];
  if (!partial && relations.some(r => !keys.has(r.source) || !keys.has(r.target))) throw new Error(promptText('creation.validation','work129_0'));
  for (const item of [...entries, ...relations]) {
    const basis = item.basis;
    if (!basis) throw new Error(promptText('creation.validation','work132_0'));
    if (basis.kind === 'candidate') continue;
    if (reading && basis.kind === 'source' && basis.excerpt) {
      const start = reading.locate(basis.sourceIndex ?? -1,basis.excerpt,basis.start);
      item.basis = { ...basis, start, end:start+basis.excerpt.length };
      continue;
    }
    const source = basis.kind === 'source' ? context.quotes[basis.sourceIndex ?? -1]?.text :
      basis.kind === 'idea' ? request.prompt : context.blueprint;
    const offset = basis.excerpt ? source?.indexOf(basis.excerpt) ?? -1 : -1;
    if (offset < 0 || !basis.excerpt) throw new Error(promptText('creation.validation','work142_0'));
    if (basis.kind === 'source') {
      const start = (request.quotes[basis.sourceIndex!]!.start ?? 0) + offset;
      item.basis = { ...basis, start, end: start + basis.excerpt.length };
    }
  }
  if (!partial && reply.questions?.some(q => !q.description)) throw new Error(promptText('creation.validation','work148_0'));
}

export async function askCreationModel(adapter: Model, task: AgentTask, request: CreationConversation, readContext: () => Context | Promise<Context>, previous: AgentInputItem[], signal: AbortSignal, originalContext?: () => Context, checkAccess?: () => void, preview?: (text: string) => void, reading?: SpaceReading, batches?: CreationBatches,
  save?: (skill: { name: string; version: number }) => void): Promise<CreationReply> {
  let instructions = promptText('creation.shared','role',{initiative:String(task.policy?.initiative),contribution:String(task.policy?.contribution)});
  if (request.phase) {
    instructions += promptText('creation.shared','assessment');
    instructions += promptText('creation.shared','phase',{phase:request.phase}) +
      (request.phase==='foundation' ? promptText('creation.foundation','goal') : promptText('creation.refine','goal')) +
      promptText('creation.shared','basis');
  }
  if (request.phase === 'foundation' && request.bodyEnabled !== undefined) instructions += request.bodyEnabled
    ? promptText('creation.foundation','body')
    : promptText('creation.foundation','frame');
  if (request.workbench) instructions += promptText('creation.workbench','goal');
  if (reading) instructions += promptText('creation.shared','reading');
  return askCreationAgent(adapter, { worldId: request.worldId, taskId: task.id, sessionId: task.sessionId,
    saved: task.creationSkills, save }, instructions, [...previous, user(request.prompt || promptText('creation.foundation','opening'))], signal, readContext,
    (reply, context, partial) => {
      if (request.workbench && reply.blueprint) throw new Error(promptText('creation.validation','work168_0'));
      if (request.phase || request.workbench) validateDraft(reply, request, originalContext?.() ?? context, reading, partial);
    }, Boolean(request.phase), checkAccess ?? (() => {}), preview, reading, batches);
}
