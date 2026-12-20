import { createHash } from 'node:crypto';
import { z } from 'zod';
import { bodyRefs, encodeText, isFolder, kindOf, locationsOf, resourceText, titleOf } from '../../client/wiki.ts';
import type { Target } from '../../contracts/collaboration.ts';
import { canonicalValue, fieldValuesError } from '../../contracts/field-values.ts';
import { isRelationDefinition } from '../../contracts/relations.ts';
import type { WorldEvidence } from '../../contracts/world-agent.ts';
import type { Change, ContentObject, Definition, WorkspaceCommand, WorkspaceState } from '../../contracts/workspace.ts';
import { compositeInput } from '../core/composite-input.ts';
import { AppError } from '../core/errors.ts';
import type { WorkspaceRepository } from './workspace.ts';
export { compositeInput };

type Input = z.infer<typeof compositeInput>;
type Item = {id:string;label:string;before:string;after:string};
function invalid(message:string):never { throw new AppError('MODEL_INVALID',message,422); }
function stale():never { throw new AppError('VERSION_CONFLICT','条目、目录或原文已变化，请重新核对。',409); }
function unavailable():never { return invalid('所需对象、定义或资料不可用，请核对当前世界和读取范围。'); }
const typedResource = z.strictObject({resource:z.uuid(),version:z.int().positive()});
const bodyKey = (edit:Input['bodies'][number]) => 'body:'+edit.resourceId+':'+edit.start;
const show = (values?:unknown[]) => !values ? '未设置' : !values.length ? '空值' :
  values.map(v => typeof v === 'string' ? v : canonicalValue(v)).join('、');
const protectedMarks = new Set(['title','body','navigation','navigation-folder','world-status','source','target',
  'relation-definition','relation-fields','relation-type']);

function definition(state:WorkspaceState,worldId:string,name:string) {
  const defs = state.definitions.filter(d => !d.system && (d.scope === worldId || d.scope === 'global') &&
    (d.id === name || d.name === name));
  if (defs.length !== 1 || defs[0]!.marks.some(mark => protectedMarks.has(mark))) unavailable();
  return defs[0]!;
}

// Select the original input by stable operation ids, then compile it again.
// No selected operation is allowed to smuggle in its unchecked prerequisite.
export function selectComposite(input:Input,selectedItems:string[],state:WorkspaceState,worldId:string):Input {
  const selected = new Set(selectedItems);
  if (!selected.size || selected.size !== selectedItems.length) invalid('请选择不重复的修改。');
  if (input.action !== 'edit' && !selected.delete('create')) invalid('需先选中创建新身份。');
  const title = input.action !== 'edit' || selected.delete('title') ? input.title : null;
  const take = (name:string) => selected.delete('field:'+definition(state,worldId,name).id);
  const aliasField = input.aliasField && take(input.aliasField) ? input.aliasField : null;
  if (aliasField && !title) invalid('保留旧名需要同时选中改名。');
  const fields = input.fields.filter(f => take(f.name));
  const bodies = input.bodies.filter(b => selected.delete(bodyKey(b)));
  const locations = selected.delete('locations') ? input.locations : [];
  if (selected.size) invalid('选定的修改不在原提案中。');
  return {...input,title,aliasField,fields,bodies,locations};
}

function parseValue(d:Definition,value:string):unknown {
  if (d.type === 'reference') return {ref:value};
  if (!['number','boolean','resource','json'].includes(d.type)) return value;
  let parsed:unknown;
  try { parsed = JSON.parse(value); } catch { invalid('请按字段类型提供数字、布尔值或 JSON。'); }
  if (d.type === 'resource') {
    const ref = typedResource.safeParse(parsed);
    if (!ref.success) invalid('请给出资料编号和版本。');
    return ref.data;
  }
  if (d.type !== 'json' && typeof parsed !== d.type) invalid('类型不匹配，布尔值请使用 true 或 false。');
  return parsed;
}

export function compileComposite(repo:WorkspaceRepository,state:WorkspaceState,worldId:string,input:Input,
  allow:(target:Target)=>boolean,evidence:WorldEvidence[],seed:string = crypto.randomUUID()) {
  if (state.revision !== repo.queries.revision()) stale();
  repo.queries.assertEditableWorld(worldId);
  const reads = new Map<string,Target>();
  const items:Item[] = [], changes:Change[] = [];
  // Recompiling a subset must allocate exactly the same identities, regardless
  // of which other operations were selected or what order they were listed in.
  function allocate(role:string) {
    const h = createHash('sha256').update(JSON.stringify([seed,worldId,role])).digest('hex');
    return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'8'+h.slice(17,20),h.slice(20,32)].join('-');
  }
  function read(kind:Target['kind'],id:string) {
    if (reads.has(id)) return;
    if (!allow({kind,id})) unavailable();
    reads.set(id,{kind,id});
  }
  const objects = new Map(state.objects.filter(o => o.worldId === worldId).map(o => [o.id,o]));
  const defs = state.definitions.filter(d => !d.system && (d.scope === worldId || d.scope === 'global'));
  function object(id:string) {
    const row = objects.get(id);
    if (!row) unavailable();
    read('object',row.id);
    return row;
  }
  function file(id:string,version:number) {
    const resource = state.resources.find(r => r.id === id && r.worldId === worldId);
    if (!resource) unavailable();
    read('resource',id);
    for (const owner of repo.queries.resourceReferenceOwners(worldId,id)) object(owner);
    repo.queries.resourceVersion(worldId,id,version);
    return resource;
  }
  function references(d:Definition,values:unknown[]) {
    for (const value of values) {
      if (d.type === 'reference') object((value as {ref:string}).ref);
      if (d.type === 'resource') {
        const r = typedResource.parse(value);
        file(r.resource,r.version);
      }
    }
  }
  const source = input.targetId ? object(input.targetId) : undefined;
  const copying = input.action === 'copy', editing = input.action === 'edit';
  if (!!source !== (editing || copying) || (!editing && !input.title)) invalid('请明确目标或新名称。');
  if (source && (kindOf(source) !== 'entry' && !(editing && kindOf(source) === 'relation' && !input.locations.length) || isRelationDefinition(state,source) || copying && isFolder(state,source)))
    invalid('请使用普通条目，目录只支持编辑。');
  const entryId = editing ? source!.id : allocate('entry');
  const title = source ? titleOf(state,source) : input.title!;
  const fields:ContentObject['fields'] = {};
  const owner = {id:entryId,worldId,kind:editing ? kindOf(source!) : 'entry' as const};
  if (source) for (const d of defs) {
    const values = source.fields[d.id];
    if (!values) continue;
    if (copying || d.marks.some(m => m === 'title' || m === 'navigation-folder' || m === 'body' || m === 'navigation'))
      read('definition',d.id);
    if (copying) references(d,values);
    fields[d.id] = [...values];
  }
  // Bootstrap only the same structural bindings as the hand editor. Ordinary
  // business fields must resolve to one existing definition.
  function binding(mark:'title'|'body'|'navigation'|'navigation-folder') {
    const candidates = defs.filter(d => d.marks.includes(mark));
    const current = candidates.filter(d => d.id in fields);
    if (current.length > 1 || (!current.length && candidates.length > 1)) invalid('存在多种绑定，请先明确字段。');
    const existing = current[0] ?? candidates[0];
    if (existing) {
      read('definition',existing.id);
      if (existing.marks.some(m => m !== mark && protectedMarks.has(m))) invalid('结构字段用途冲突。');
      return existing.id;
    }
    const id = allocate('definition:'+mark);
    const names = {title:'名称',body:'正文',navigation:'位置','navigation-folder':'导航文件夹'};
    const types = {title:'text',body:'resource',navigation:'reference','navigation-folder':'boolean'} as const;
    changes.push({type:'definition.put',definition:{id,scope:worldId,name:names[mark],type:types[mark],marks:[mark],
      constraints:mark === 'navigation' ? {sameWorld:true} : mark === 'navigation-folder' ? {maxCount:1} : {}}});
    return id;
  }
  if (input.title && (!editing || title !== input.title)) {
    fields[binding('title')] = [input.title];
    items.push({id:editing ? 'title' : 'create',label:editing ? '名称' : copying ? '复制条目' :
      input.action === 'folder' ? '新建目录' : '新建条目',before:source ? title : '',after:input.title});
  }
  if (input.action === 'folder') fields[binding('navigation-folder')] = [true];
  if (input.action === 'create') {
    const id = allocate('body');
    changes.push({type:'resource.put',id,worldId,path:'wiki/'+id+'.md',space:false,mime:'text/markdown',content:''});
    fields[binding('body')] = [{resource:id,version:1}];
  }
  const edited = new Set<string>();
  function updateField({name,op,values}:Input['fields'][number],alias=false) {
    const d = definition(state,worldId,name);
    read('definition',d.id);
    if (edited.has(d.id)) invalid('同一字段请合并为一项。');
    edited.add(d.id);
    if (alias && (d.type !== 'text' || !editing || !input.title || title === input.title)) invalid('请确认改名及别名字段。');
    if ((!values.length) !== (op === 'clear' || op === 'unset')) invalid('请核对操作和值的数量。');
    const before = fields[d.id];
    references(d,before ?? []);
    const requested = values.map(value => parseValue(d,value));
    references(d,requested);
    const keys = new Set(requested.map(canonicalValue));
    let next = requested;
    if (op === 'add') {
      const all = new Map((before ?? []).map(v => [canonicalValue(v),v]));
      for (const v of requested) all.set(canonicalValue(v),v);
      next = [...all.values()];
    } else if (op === 'remove') {
      next = (before ?? []).filter(v => !keys.delete(canonicalValue(v)));
      if (keys.size) invalid('待移除的值不在当前字段内。');
    }
    if (op === 'unset') delete fields[d.id];
    else fields[d.id] = next;
    if (canonicalValue(before) !== canonicalValue(fields[d.id]))
      items.push({id:'field:'+d.id,label:d.name,before:show(before),after:show(fields[d.id])});
  }
  if (input.aliasField) updateField({name:input.aliasField,op:'add',values:[title]},true);
  input.fields.forEach(f => updateField(f));

  function paths(ids:string[]) {
    const chain = (id:string,seen:Set<string>):string[] => {
      if (id === entryId || seen.has(id)) invalid('目录位置不能形成循环。');
      const folder = object(id);
      if (!isFolder(state,folder)) invalid('请选择当前世界的目录。');
      for (const d of defs) if (d.id in folder.fields && d.marks.some(m => ['title','navigation','navigation-folder'].includes(m)))
        read('definition',d.id);
      const parents = locationsOf(state,folder);
      const name = titleOf(state,folder);
      if (!parents.length) return [name];
      return parents.flatMap(parent => chain(parent,new Set([...seen,id])).map(p => p+' / '+name));
    };
    return ids.flatMap(id => chain(id,new Set())).join('、') || '待整理';
  }
  if (input.locations.length) {
    const before = source ? locationsOf(state,source) : [];
    const next = new Set(before);
    for (const {op,id} of input.locations) {
      if (op === 'clear') {
        if (id || input.locations.length > 1) invalid('转为待整理应单独指定。');
        next.clear();
      } else {
        if (!id) invalid('请指定目录。');
        if (op === 'move') {
          if (before.length > 1 || input.locations.length > 1) invalid('多位置移动请明确移除和新增的目录。');
          next.clear();
        }
        if (op === 'remove') {
          if (!next.delete(id)) invalid('条目不在指定目录。');
        } else next.add(id);
      }
    }
    if (canonicalValue(before) !== canonicalValue([...next])) {
      const after = paths([...next]);
      items.push({id:'locations',label:'位置',before:paths(before),after});
      fields[binding('navigation')] = [...next].map(ref => ({ref}));
    }
  }
  if (input.action === 'folder' || source && isFolder(state,source) && (input.title || input.locations.length)) {
    const positions = locationsOf(state,{id:entryId,worldId,fields});
    const name = input.title ?? title;
    for (const row of objects.values()) if (row.id !== entryId && isFolder(state,row) && titleOf(state,row) === name) {
      const other = locationsOf(state,row);
      if (!positions.length && !other.length || positions.some(id => other.includes(id))) {
        object(row.id);
        invalid('目标位置已有同名目录。');
      }
    }
  }

  const refs = source ? bodyRefs(state,source) : [];
  for (const edit of input.bodies) if (refs.filter(r => r.resource === edit.resourceId && r.version === edit.version).length !== 1)
    stale();
  for (const ref of refs) {
    const edits = input.bodies.filter(e => e.resourceId === ref.resource && e.version === ref.version)
      .sort((a,b) => b.start-a.start);
    if (!copying && !edits.length) continue;
    const resource = file(ref.resource,ref.version);
    const saved = repo.queries.resourceVersion(worldId,ref.resource,ref.version);
    if (saved.chunked || !/\.md$/i.test(resource.path) || resource.version !== ref.version) stale();
    const detach = copying || edits[0]!.detach;
    if (!detach && (resource.space !== false || state.objects.flatMap(o => Object.values(o.fields).flat())
      .filter(v => v && typeof v === 'object' && 'resource' in v && v.resource === ref.resource).length !== 1))
      invalid('共享或原始正文请明确另存独立副本。');
    const text = resourceText({...state,resourceVersions:[saved]},ref.resource,ref.version);
    let output = text, next = text.length+1;
    for (const edit of edits) {
      const {start,end,original,replacement} = edit;
      if (edit.detach !== edits[0]!.detach || start >= next || end > next || end < start || end > text.length ||
        original !== text.slice(start,end) || original === replacement || /[\uD800-\uDFFF]/u.test(original+replacement) ||
        [start,end].some(at => /[\uDC00-\uDFFF]/.test(text.charAt(at)))) stale();
      if (!evidence.some(e => e.worldId === worldId && e.resourceId === ref.resource && e.version === ref.version &&
        e.start >= 0 && e.start <= start && end <= e.end && e.end <= text.length && e.excerpt === text.slice(e.start,e.end)))
        invalid('请先读取对应版本和修改区间的原文。');
      for (const m of replacement.matchAll(/\[\[([^\n\[\]|]+)(?:\|[^\n\[\]]+)?\]\]/g)) object(m[1]!);
      output = output.slice(0,start)+replacement+output.slice(end);
      items.push({id:bodyKey(edit),label:(detach ? '独立副本 · ' : '')+ref.fieldName+' · 第 '+(start+1)+' 字',before:original,after:replacement});
      next = start;
    }
    const id = detach ? allocate('body:'+ref.fieldId+':'+ref.resource+':'+ref.version) : ref.resource;
    changes.push({type:'resource.put',id,worldId,path:detach ? 'wiki/'+id+'.md' : resource.path,
      space:false,mime:saved.mime,content:edits.length ? encodeText(output) : saved.content});
    fields[ref.fieldId] = fields[ref.fieldId]!.map(v => v && typeof v === 'object' && 'resource' in v &&
      v.resource === ref.resource && 'version' in v && v.version === ref.version ? {resource:id,version:detach ? 1 : ref.version+1} : v);
  }
  if (!items.length) invalid('内容已一致，无需提交。');
  const set:ContentObject['fields'] = {}, unset:string[] = [];
  for (const d of defs) {
    const values = fields[d.id];
    if (editing && canonicalValue(values) === canonicalValue(source!.fields[d.id])) continue;
    if (!values) {
      if (editing) unset.push(d.id);
      continue;
    }
    // Resource writes and references to their new versions are validated together below.
    const error = d.type === 'resource' ? undefined : fieldValuesError(state,d,owner,values);
    if (error) invalid(error);
    set[d.id] = values;
  }
  for (const c of changes) if (c.type === 'definition.put') set[c.definition.id] = fields[c.definition.id]!;
  changes.push(editing ? {type:'object.update',id:entryId,set,unset} :
    {type:'object.create',id:entryId,worldId,kind:'entry',fields});
  const command:WorkspaceCommand = {operationId:allocate('command'),worldId,baseRevision:state.revision,changes};
  repo.prepare(command,{actor:'agent',taskId:seed});
  return {command,entryId,title,items,reads:[...reads.values()]};
}
