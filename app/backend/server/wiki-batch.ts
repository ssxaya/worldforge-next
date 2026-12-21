import { promptText } from './prompts.ts';
import {isFolder,kindOf,titleOf} from '../../client/wiki.ts';
import {isRelationDefinition,relationTypeId,relationFields} from '../../contracts/relations.ts';
import type {BatchInput,WikiEditProposal,WorldEvidence} from '../../contracts/world-agent.ts';
import type {Change,Definition,WorkspaceState} from '../../contracts/workspace.ts';
import type {Target} from '../../contracts/collaboration.ts';
import {canonical,definitionSchema} from '../core/model.ts';
import {compileComposite} from './wiki-composite.ts';
import {compileIdentity,stableId} from './wiki-identity.ts';
import type {WorkspaceRepository} from './workspace.ts';

export class BatchError extends Error {}
function stop(message=promptText('wiki.feedback','batch12')):never { throw new BatchError(message); }
function decimal(text:string) {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(text)) return;
  const n=Number(text);
  if (Math.abs(n)<=Number.MAX_SAFE_INTEGER && String(n)===text.replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'')) return n;
}
function convert(value:unknown,type:string,map:Map<string,string>) {
  if (!['string','number','boolean'].includes(typeof value)) return;
  const text=map.get(String(value))??String(value);
  if (type==='number') return decimal(text);
  if (type==='boolean') return text==='true'?true:text==='false'?false:undefined;
  return text;
}

export function compileBatch(repo:WorkspaceRepository,state:WorkspaceState,worldId:string,input:BatchInput,
  allow:(target:Target)=>boolean,evidence:WorldEvidence[],seed:string,selection?:string[]) {
  repo.queries.assertEditableWorld(worldId);
  if (state.revision!==repo.queries.revision()) stop(promptText('wiki.feedback','batch29'));
  const reads=new Map<string,Target>(),items:WikiEditProposal['items']=[],changes:Change[]=[],notes:string[]=[];
  const touched=new Set<string>(), selected=selection && new Set(selection);
  function read(kind:Target['kind'],id:string) {
    if (reads.has(kind+id)) return;
    if (!allow({kind,id})) stop(promptText('wiki.feedback','batch34'));
    reads.set(kind+id,{kind,id});
  }
  let entryId=worldId;
  function add(id:string,label:string,before:string,after:string,part:Change[]) {
    if (selected && !selected.has(id)) return;
    for (const change of part) {
      if (change.type==='object.update' || change.type==='object.delete' || change.type==='object.create') {
        if (touched.has(change.id)) stop(promptText('wiki.feedback','batch42'));
        touched.add(change.id);
        if (entryId===worldId && change.type!=='object.delete') entryId=change.id;
      }
    }
    items.push({id,label,before,after});changes.push(...part);
  }
  const rows=state.objects.filter(o=>o.worldId===worldId);
  const defs=state.definitions.filter(d=>!d.system&&(d.scope===worldId||d.scope==='global'));
  const {definition:d,fill}=input;
  if (d) {
    const old=defs.find(x=>x.id===d.id);
    if (old?.scope==='global') stop(promptText('wiki.feedback','batch54'));
    if (d.op==='create'?d.id!==null:!old || old.marks.length || !['number','boolean','text','choice'].includes(old.type)) stop();
    if (old) read('definition',old.id);
    const id=old?.id??stableId(seed,'definition');
    const owners=rows.filter(o=>o.fields[id]);
    for (const owner of owners) read('object',owner.id);
    if (d.op==='delete') {
      if (owners.length || !old) stop(promptText('wiki.feedback','batch61'));
      add(id,'删除停用字段',canonical(old),'',[{type:'definition.delete',id}]);
    } else {
      if (defs.some(x=>x.name===d.name&&x.id!==id)) stop(promptText('wiki.feedback','batch64'));
      const comment=d.comment??old?.comment;
      const definition=definitionSchema.parse({id,name:d.name,scope:worldId,type:d.type,marks:[],
        constraints:d.constraints===null?old?.constraints??{}:JSON.parse(d.constraints),...(comment!==undefined?{comment}:{})});
      const mapping=new Map(d.replace.map(v=>[v.from,v.to]));
      if (mapping.size!==d.replace.length) stop();
      const part:Change[]=[{type:'definition.put',definition}],failures:string[]=[],diff:string[]=[];
      for (const owner of owners) {
        const values=owner.fields[id]!;
        const updated=values.map(v=>convert(v,d.type,mapping));
        const options=definition.constraints.options;
        if (updated.some(v=>v===undefined || options&&!options.includes(String(v)))) {
          failures.push(titleOf(state,owner));continue;
        }
        if (canonical(values)===canonical(updated)) continue;
        diff.push(titleOf(state,owner)+' '+canonical(values)+' → '+canonical(updated));
        part.push({type:'object.update',id:owner.id,set:{[id]:updated}});
      }
      if (failures.length) stop(promptText('wiki.feedback','batch82')+failures.length+' 项：'+failures.slice(0,30).join('、'));
      add(id,'字段与迁移 · '+d.name,old?canonical(old):'',[canonical(definition),...diff].join('\n'),part);
      if (!old) defs.push({...definition,version:1});
    }
  }
  if (input.template) {
    const spec=input.template;
    const row=rows.find(o=>o.id===spec.id && isRelationDefinition(state,o));
    if (!row) stop();
    read('object',row.id);
    const config=defs.filter(x=>x.marks.includes('relation-fields')&&row.fields[x.id]);
    if (config.length!==1) stop();
    const key=config[0]!.id;
    read('definition',key);
    const original=relationFields(state,row);
    const all=[...spec.add,...spec.remove];
    if (!all.length || new Set(all).size!==all.length) stop();
    for (const id of all) {
      if (original.some(c=>c.fieldId===id)!==spec.remove.includes(id) || !defs.some(x=>x.id===id&&!x.marks.length)) stop();
      read('definition',id);
    }
    for(const owner of rows.filter(r=>relationTypeId(state,r)===row.id)) read('object',owner.id);
    const next=[...original.filter(c=>!spec.remove.includes(c.fieldId)),...spec.add.map(fieldId=>({fieldId}))];
    const names=(ids:string[])=>ids.map(id=>defs.find(d=>d.id===id)!.name).join('、');
    add(row.id,'关系定义 · '+titleOf(state,row),'移除 '+(names(spec.remove)||'无'),'添加 '+(names(spec.add)||'无')+'，保留已有实例值',
      [{type:'object.update',id:row.id,set:{[key]:next}}]);
  }
  if (fill) {
    function resolve(name:string):Definition {
      const candidates=defs.filter(x=>x.name===name);
      if (candidates.length!==1 || candidates[0]!.marks.length) stop();
      const def=candidates[0]!;
      if (state.definitions.some(x=>x.id===def.id)) read('definition',def.id);
      return def;
    }
    const source=resolve(fill.source),dest=resolve(fill.field);
    if (source.id===dest.id || !['number','text'].includes(source.type) || dest.type!=='number' ||
        d && (d.id===source.id || d.id===dest.id)) stop();
    for (let start=0;start<rows.length;start+=50) for(const row of rows.slice(start,start+50)) {
      if (kindOf(row)!=='entry'||isFolder(state,row)||isRelationDefinition(state,row)) continue;
      const label=titleOf(state,row);
      if (!label.startsWith(fill.prefix)) continue;
      read('object',row.id);
      const raw=row.fields[source.id],current=row.fields[dest.id];
      const n=raw?.length===1 ? decimal(String(raw[0]).trim()) : undefined;
      if (n===undefined || current?.length) {
        notes.push(label+' · '+(current?.length?'已有值':!raw?.length?'未填写':'非固定数值')+'，保留原样');continue;
      }
      add(row.id,label+' · '+dest.name,canonical(current??[]),String(n),[{type:'object.update',id:row.id,set:{[dest.id]:[n]}}]);
    }
  }
  for (const [index,action] of [...input.edits,...input.identities].entries()) {
    const key=stableId(seed,'part:'+index);
    if (selected && !selected.has(key)) continue;
    const result=action.action==='identity'?compileIdentity(repo,state,worldId,action,allow,key):
      compileComposite(repo,state,worldId,action,allow,evidence,key);
    for (const t of result.reads) read(t.kind,t.id);
    add(key,result.title+' · '+result.items.map(i=>i.label).join('、'),result.items.map(i=>i.before).join('\n'),
      result.items.map(i=>i.after).join('\n'),result.command.changes);
  }
  if (!items.length || items.length>1000 || selected && items.length!==selected.size) stop(promptText('wiki.feedback','batch142'));
  const command={operationId:stableId(seed,'batch'),worldId,baseRevision:state.revision,changes};
  repo.prepare(command,{actor:'agent',taskId:seed});
  return {command,entryId,title:'批量维护',items,notes,reads:[...reads.values()]};
}
