import { createHash } from 'node:crypto';
import { bodyRefs, isFolder, kindOf, newObject, resourceText, titleOf, valuesFor } from '../../client/wiki.ts';
import type { IdentityInput } from '../../contracts/world-agent.ts';
import type { Change, ContentObject, WorkspaceState } from '../../contracts/workspace.ts';
import type { Target } from '../../contracts/collaboration.ts';
import { isRelationDefinition } from '../../contracts/relations.ts';
import { canonical } from '../core/model.ts';
import { AppError } from '../core/errors.ts';
import type { WorkspaceRepository } from './workspace.ts';

function stop():never {throw new AppError('MODEL_INVALID','请核对身份、端点、字段和依赖处理方式。',422);}
export function stableId(seed:string,role:string) {
  const h=createHash('sha256').update(JSON.stringify([seed,role])).digest('hex');
  return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'8'+h.slice(17,20),h.slice(20,32)].join('-');
}
export function compileIdentity(repo:WorkspaceRepository,state:WorkspaceState,worldId:string,input:IdentityInput,
  allow:(t:Target)=>boolean,seed:string) {
  if (repo.queries.revision()!==state.revision) stop();
  repo.queries.assertEditableWorld(worldId);
  const {op,targetId,otherId,title,from,to,fields,redirects}=input;
  const rows=state.objects.filter(o=>o.worldId===worldId);
  const reads=new Map<string,Target>();
  const read=(kind:Target['kind'],id:string)=>{
    if (!allow({kind,id})) stop();
    reads.set(kind+id,{kind,id});
  };
  const obj=(id:string|null)=>{
    const row=rows.find(o=>o.id===id);
    if (!row || kindOf(row)==='world' || isRelationDefinition(state,row)) stop();
    read('object',row.id);
    return row;
  };
  const def=(id:string)=>{
    const d=state.definitions.find(d=>d.id===id && !d.system && (d.scope===worldId || d.scope==='global'));
    if (!d) stop();
    read('definition',id);
    return d;
  };
  const name=(id:string)=>titleOf(state,obj(id));
  const list=(ids:string[])=>ids.map(name).join('、');
  const ends=(row:ContentObject,mark:'source'|'target')=>(valuesFor(state,row,mark) as {ref:string}[]).map(v=>v.ref);
  function describe(row:ContentObject) {
    const title=titleOf(state,row);
    return kindOf(row)==='relation' ? list(ends(row,'source'))+' → '+title+' → '+list(ends(row,'target')) : title;
  }
  const changes:Change[]=[];
  const id=stableId(seed,'object');
  let entryId=targetId??id;
  let before='',after='',label='';
  const source=targetId ? obj(targetId) : undefined;
  if (source) before=describe(source);
  const checkEnds=(a:string[],b:string[])=>{
    if (!a.length || !b.length || new Set([...a,...b]).size!==a.length+b.length) stop();
    for (const end of [...a,...b]) if (end===targetId || isFolder(state,obj(end))) stop();
  };
  if (op!=='connect' && op!=='endpoints' && (from.length || to.length)) stop();
  if (op!=='merge' && op!=='split' && fields.length) stop();
  if (op!=='merge' && op!=='delete' && op!=='split' && redirects.length) stop();
  if (op!=='merge' && op!=='delete' && otherId || op!=='connect' && op!=='split' && title) stop();
  if (op==='connect') {
    if (!title || targetId) stop();
    checkEnds(from,to);
    const created=newObject(state,worldId,title,'relation',from,to);
    const ids=new Map<string,string>();
    for (const change of created.command.changes) {
      if (change.type==='definition.put') {
        const key=stableId(seed,change.definition.marks.join());
        ids.set(change.definition.id,key);
        changes.push({...change,definition:{...change.definition,id:key}});
      } else if (change.type==='object.create') {
        const values=Object.fromEntries(Object.entries(change.fields).map(([fid,value])=>[ids.get(fid)??def(fid).id,value]));
        changes.push({...change,id,fields:values});
      } else stop();
    }
    label='建立关系'; after=list(from)+' → '+title+' → '+list(to);
  } else if (!source) stop();
  else if (op==='reverse' || op==='endpoints' || op==='unlink') {
    if (kindOf(source)!=='relation') stop();
    if (op==='unlink') {
      label='解除关系';after='保留端点和正文资源';
      changes.push({type:'object.delete',id:source.id});
    } else {
      const a=op==='reverse'?ends(source,'target'):from, b=op==='reverse'?ends(source,'source'):to;
      checkEnds(a,b);
      const key=(mark:'source'|'target')=>{
        const found=state.definitions.filter(d=>d.marks.includes(mark) && source.fields[d.id]?.length);
        if (found.length!==1) stop();
        return def(found[0]!.id).id;
      };
      const left=key('source'),right=key('target');
      if (left===right) stop();
      changes.push({type:'object.update',id:source.id,set:{[left]:a.map(ref=>({ref})),[right]:b.map(ref=>({ref}))}});
      label=op==='reverse'?'反转关系':'调整端点';after=list(a)+' → '+name(source.id)+' → '+list(b);
    }
  } else {
    if (kindOf(source)!=='entry') stop();
    const folder=isFolder(state,source);
    if (folder && op!=='delete') stop();
    const other=otherId?obj(otherId):undefined;
    if (other && (other.id===source.id || kindOf(other)!=='entry' || isFolder(state,other)!==folder)) stop();
    if (op==='merge' && !other || op==='split' && (!title || !fields.length || rows.some(o=>titleOf(state,o)===title))) stop();
    const dest=op==='split'?id:other?.id;
    const refs=repo.references().filter(r=>r.targetId===source.id && r.kind==='object');
    if (op!=='split' && refs.some(r=>!redirects.some(x=>x.ownerId===r.ownerId && x.fieldId===r.fieldId))) stop();
    const patches=new Map<string,ContentObject['fields']>();
    const impacts:string[]=[];
    for (const r of redirects) {
      if (!dest || !refs.some(x=>x.ownerId===r.ownerId && x.fieldId===r.fieldId) || r.ownerId===dest || r.ownerId===source.id) stop();
      const owner=obj(r.ownerId), d=def(r.fieldId);
      if (d.type!=='reference' || d.marks.includes('navigation') && isFolder(state,owner)) stop();
      const set=patches.get(owner.id)??{};
      if (set[d.id]) stop();
      const original=owner.fields[d.id] as {ref:string}[];
      if (original.some(v=>v.ref===dest) || kindOf(owner)==='relation' && [...ends(owner,'source'),...ends(owner,'target')].includes(dest)) stop();
      set[d.id]=original.map(v=>v.ref===source.id?{ref:dest}:v);
      patches.set(owner.id,set);
      impacts.push(describe(owner)+' · '+d.name+' 改指 '+(other?name(other.id):title));
    }
    for (const [id,set] of patches) changes.push({type:'object.update',id,set});
    if (op==='merge' || op==='split') {
      const set:ContentObject['fields']={},unset:string[]=[];
      const keys=new Set(fields.map(f=>f.fieldId));
      if (keys.size!==fields.length || fields.some(f=>!source.fields[f.fieldId])) stop();
      for (const [fid,values] of Object.entries(source.fields)) {
        if (fid.startsWith('sys.')) continue;
        const d=def(fid);
        if (d.marks.includes('title')) {
          if (keys.has(fid)) stop();
          if (op==='split') set[fid]=[title];
          continue;
        }
        const existing=other?.fields[fid]??[];
        const mode=fields.find(f=>f.fieldId===fid)?.mode;
        if (op==='split' && !mode) continue;
        if (op==='merge' && existing.length && !mode && canonical(values)!==canonical(existing)) stop();
        if (op==='split' && mode!=='source') stop();
        if (mode==='keep') {impacts.push(d.name+' 保留目标值');continue;}
        if (d.type==='reference') for (const v of values as {ref:string}[]) obj(v.ref);
        if (d.type==='resource') for (const v of values as {resource:string}[]) read('resource',v.resource);
        set[fid]=mode==='combine'?[...new Map([...existing,...values].map(v=>[canonical(v),v])).values()]:values;
        if (op==='split') unset.push(fid);
        impacts.push(d.name+' '+canonical(existing)+' → '+canonical(set[fid]));
      }
      if (other) {
        if (Object.keys(set).length) changes.push({type:'object.update',id:other.id,set});
        label='合并条目';entryId=other.id;after='保留 '+name(other.id);
      } else {
        changes.push({type:'object.create',worldId,id,kind:'entry',fields:set},{type:'object.update',id:source.id,unset});
        label='拆分条目';entryId=id;after='移入新条目 '+title;
      }
    } else {
      label=folder?'删除空目录':'删除条目';
      after='保留原件、正文资源和其他条目';
      for (const ref of bodyRefs(state,source)) read('resource',ref.resource);
    }
    if (op!=='split') changes.push({type:'object.delete',id:source.id});
    if (impacts.length) after+='\n'+impacts.join('\n');
  }
  if (op==='unlink' || op==='delete' || op==='merge') {
    const retained:string[]=[];
    for (const [key,values] of Object.entries(source!.fields)) {
      if (key.startsWith('sys.')) continue;
      const d=def(key);
      if (d.type==='resource') for (const v of values as {resource:string,version:number}[]) {
        read('resource',v.resource);
        const file=state.resources.find(r=>r.id===v.resource && r.worldId===worldId);
        if (!file) stop();
        const shared=repo.references().some(r=>r.targetId===v.resource && r.ownerId!==source!.id);
        retained.push((shared?'共享':'')+d.name+' '+file.path+' v'+v.version);
      }
      if (d.type==='reference') for (const v of values as {ref:string}[]) {
        const target=v.ref===worldId ? (read('object',worldId),rows.find(r=>r.id===worldId)!) : obj(v.ref);
        if (d.marks.includes('navigation')) before+=' · 目录 '+titleOf(state,target);
      }
    }
    if (retained.length) after+='\n保留资源 · '+retained.join('、');
    const mentions=new Set<string>();
    let partial=false;
    for (const row of rows) for (const ref of bodyRefs(state,row)) {
      if (row.id===targetId) continue;
      const saved=repo.queries.resourceVersion(worldId,ref.resource,ref.version);
      if (saved.chunked || !saved.mime.startsWith('text/')) { partial=true;continue; }
      const raw=resourceText({...state,resourceVersions:[saved]},ref.resource,ref.version);
      const linked=raw.includes('[['+targetId+'|') || raw.includes('[['+targetId+']]');
      if (linked || raw.includes(titleOf(state,source!))) {
        read('object',row.id);read('resource',ref.resource);
        mentions.add(titleOf(state,row)+(linked?'（双链将失效）':'（可能提及）'));
      }
    }
    if (partial) after+='\n部分正文未核对';
    if (mentions.size) after+='\n保留原文 · '+[...mentions].join('、');
  }
  if (before===after) stop();
  const command={operationId:stableId(seed,'command'),worldId,baseRevision:state.revision,changes};
  repo.prepare(command,{actor:'agent',taskId:seed});
  return {command,entryId,title:source?titleOf(state,source):title!,items:[{id:'identity',label,before,after}],reads:[...reads.values()]};
}
