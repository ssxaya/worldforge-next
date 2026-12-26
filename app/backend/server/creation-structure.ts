import { bodyRefs, editWorld, encodeText, isFolder, kindOf, newObject, textResourceKind, titleOf, valuesFor } from '../../client/wiki.ts';
import type { Target } from '../../contracts/collaboration.ts';
import type { CreationReply, CreationStructure } from '../../contracts/creation-chat.ts';
import type { Change, WorkspaceCommand, WorkspaceState } from '../../contracts/workspace.ts';
import { AppError } from '../core/errors.ts';

type ProposedField=NonNullable<CreationStructure['entries'][number]['fields']>[number];
function fieldOptions(state:WorkspaceState,worldId:string,field:ProposedField,values:Record<string,unknown[]>) {
  const named=state.definitions.filter(d=>(d.scope===worldId||d.scope==='global') && d.name===field.name && !d.system);
  const bound=named.filter(d=>Object.hasOwn(values,d.id));
  const pool=field.fieldId ? named.filter(d=>d.id===field.fieldId) : bound.length ? bound : named;
  const match=pool.length===1 ? pool[0] : undefined;
  const usable=match?.type==='text' && !match.marks.length && (!Object.keys(match.constraints).length || Object.hasOwn(values,match.id));
  return {match:usable?match:undefined,ambiguous:!usable && (!!field.fieldId || named.length>0)};
}
const proposedFields=(e:CreationStructure['entries'][number]):ProposedField[] =>
  e.concept ? [{ name:'概念类型',value:e.concept },...e.fields??[]] : e.fields??[];

export function fieldReview(state:WorkspaceState,worldId:string,reply:CreationReply,reads:Target[]) {
  const notes:string[]=[];
  for (const entry of reply.structure?.entries??[]) {
    const object=entry.existingId && reads.some(t=>t.kind==='object'&&t.id===entry.existingId)
      ? state.objects.find(o=>o.worldId===worldId&&o.id===entry.existingId):undefined;
    if(entry.existingId && !object) continue;
    for(const field of proposedFields(entry)){
      const {match,ambiguous}=fieldOptions(state,worldId,field,object?.fields??{});
      const old=match && object?.fields[match.id];
      const label='「'+entry.title+'」的“'+field.name+'”';
      if(ambiguous) notes.push(label+'有同名或不兼容定义，请明确指定字段或更名。');
      else if(old?.length && !old.includes(field.value)) notes.push(label+'已有 '+old.length+' 项。默认保留原值并追加“'+field.value.slice(0,160)+'”，请核对后采纳。');
    }
  }
  return notes;
}

export function creationCommand(state: WorkspaceState, worldId: string, taskId: string, reply: CreationReply, reads: Target[]): WorkspaceCommand | undefined {
  const structure = reply.structure;
  if (!reply.blueprint && !structure?.entries.length && !structure?.relations.length) return;
  const root = state.objects.find(item => item.id === worldId && item.worldId === worldId);
  if (!root) throw new AppError('NOT_FOUND', '这个世界已经不存在。', 404);
  if (state.revision !== reply.basedOnRevision) throw new AppError('VERSION_CONFLICT', '草案已更新，请根据最新内容重新生成建议。', 409);
  const body = reply.blueprint && bodyRefs(state, root)[0];
  if (body) {
    const file = state.resources.find(item => item.id === body.resource && item.worldId === worldId);
    const version = state.resourceVersions.find(item => item.id === body.resource && item.version === body.version);
    if (!file || !version || !textResourceKind(file.path, version.mime)) throw new AppError('MODEL_SOURCE_FORMAT', '当前蓝图必须保留原件。', 422);
  }

  const changes: Change[] = reply.blueprint ? editWorld(state, root, '', reply.blueprint, false, true, false).changes : [];
  // Each proposal supplies an independent source and target. A dual-purpose field cannot store both.
  const definitions = state.definitions.filter(field => !(field.marks.includes('source') && field.marks.includes('target')));
  const available = { ...state, definitions, objects: [...state.objects] };
  function append(batch: Change[]) {
    changes.push(...batch);
    for (const change of batch) {
      if (change.type === 'definition.put') {
        const definition = change.definition;
        available.definitions.push({ ...definition, scope: definition.scope ?? worldId, version: 1 });
      }
      if (change.type === 'object.create') {
        available.objects.push({ id: change.id, worldId: change.worldId, fields: { ...change.fields, 'sys.kind': [change.kind] } });
      }
    }
  }
  const ids = new Map<string, string>();
  const scoped = new Set(reads.filter(target => target.kind === 'object').map(target => target.id));
  for (const entry of structure?.entries ?? []) {
    if (ids.has(entry.key)) throw new AppError('MODEL_OUTPUT', '建议中有重复的条目编号。', 422);
    const existing = entry.existingId ? state.objects.find(o => o.id === entry.existingId && scoped.has(o.id) && o.worldId === worldId && kindOf(o) === 'entry' && !isFolder(state, o)) : undefined;
    if (entry.existingId && (!existing || titleOf(state, existing) !== entry.title || entry.body || [...ids.values()].includes(entry.existingId))) {
      throw new AppError('MODEL_OUTPUT', '复用条目须来自本轮获准目录，保持名称和原正文。', 422);
    }
    if (!entry.existingId && reply.assessment && available.objects.some(item => item.worldId === worldId &&
      kindOf(item) === 'entry' && !isFolder(available, item) && titleOf(available, item) === entry.title)) {
      throw new AppError('MODEL_OUTPUT', '世界中已有同名条目，请复用现有条目或另取名称。', 422);
    }
    const created = existing ? undefined : newObject(available, worldId, entry.title, 'entry');
    const batch = created?.command.changes ?? [];
    const object = batch.find(change => change.type === 'object.create');
    const document = batch.find(change => change.type === 'resource.put');
    if (document?.type === 'resource.put' && entry.body) document.content = encodeText(entry.body);
    const set: Record<string,unknown[]> = {};
    const unset:string[]=[];
    const seen=new Set<string>();
    for(const field of proposedFields(entry)){
      let {match:matching,ambiguous}=fieldOptions(available,worldId,field,existing?.fields??{});
      if (ambiguous) throw new AppError('MODEL_OUTPUT','同名字段有歧义或类型不兼容，请指定合适的字段或更名。',422);
      if (field.operation==='replace'||field.operation==='remove') {
        if(!existing || !matching || !existing.fields[matching.id]?.length)
          throw new AppError('MODEL_OUTPUT','只能替换或移除已有字段值。',422);
      }
      if (!matching) {
        const definition = { id: crypto.randomUUID(), scope: worldId, name: field.name, type: 'text' as const, marks: [], constraints: {} };
        append([{ type: 'definition.put', definition }]);
        matching = { ...definition, version: 1 };
      }
      const id=matching.id;
      if (seen.has(id)) throw new AppError('MODEL_OUTPUT','同一条目不能有重复的提议字段。',422);
      seen.add(id);
      const old=existing?.fields[id]??[];
      if(field.operation==='remove'){
        if(!old.includes(field.value)) throw new AppError('MODEL_OUTPUT','要移除的值不存在。',422);
        const retained=old.filter(v=>v!==field.value);
        if(retained.length) set[id]=retained;
        else unset.push(id);
      } else if(field.operation==='replace'){
        if(old.length!==1 || old[0]!==field.value) set[id]=[field.value];
      } else if(!(field.operation==='fill'&&old.length) && !old.includes(field.value)) set[id]=[...old,field.value];
    }
    if (object) Object.assign(object.fields,set);
    if (existing && (Object.keys(set).length || unset.length)) {
      batch.push({type:'object.update',id:existing.id,...(Object.keys(set).length?{set}:{}),...(unset.length?{unset}:{})});
    }
    append(batch);
    ids.set(entry.key, existing?.id ?? created!.id);
  }
  for (const relation of structure?.relations ?? []) {
    const source = ids.get(relation.source), target = ids.get(relation.target);
    if (!source || !target) throw new AppError('MODEL_OUTPUT', '建议的关系必须指向同一提议中的条目。', 422);
    if (available.objects.some(o => o.worldId === worldId && kindOf(o) === 'relation' && titleOf(available, o) === relation.title &&
      JSON.stringify(valuesFor(available, o, 'source')) === JSON.stringify([{ ref: source }]) &&
      JSON.stringify(valuesFor(available, o, 'target')) === JSON.stringify([{ ref: target }]))) continue;
    append(newObject(available, worldId, relation.title, 'relation', [source], [target]).command.changes);
  }
  return changes.length ? { worldId, operationId: taskId, baseRevision: state.revision, changes } : undefined;
}
