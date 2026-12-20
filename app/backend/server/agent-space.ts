import type { SpaceInput } from '../../contracts/world-agent.ts';
import type { Target } from '../../contracts/collaboration.ts';
import type { WorkspaceState,Change } from '../../contracts/workspace.ts';
import type { WorkspaceRepository } from './workspace.ts';
import {stableId} from './wiki-identity.ts';
import {AppError} from '../core/errors.ts';

function stop():never{throw new AppError('MODEL_INVALID','核对原件、版本、引用和目标路径。',422);}
export function compileSpace(repo:WorkspaceRepository,state:WorkspaceState,worldId:string,input:SpaceInput,
  allow:(t:Target)=>boolean,seed:string){
  repo.queries.assertEditableWorld(worldId);
  const {targetId,op,text,version}=input;
  const source=state.resources.find(r=>r.worldId===worldId&&r.id===targetId&&r.space);
  const reads:Target[]=[];
  const read=(target:Target)=>{
    if(!allow(target))stop();
    reads.push(target);
  };
  if(op==='save'){
    if(targetId!==null||version!==null)stop();
  }else{
    if(!source||source.version!==version)stop();
    read({kind:'resource',id:source.id});
    for(const id of repo.queries.resourceReferenceOwners(worldId,source.id))read({kind:'object',id});
    if(op==='delete'&&reads.length>1)stop();
  }
  const writing=op==='save'||op==='replace';
  const relocating=op==='save'||op==='copy'||op==='move';
  if(writing!==(text!==null)||relocating!==(input.path!==null))stop();
  const path=input.path??(op==='archive'?'归档/':'')+source!.path;
  if(/^(wiki|\.|\/)/i.test(path.split('/')[0]!) || /[\u0000-\u001f]/u.test(path))stop();
  if((relocating||op==='archive')&&state.resources.some(r=>r.worldId===worldId&&r.path.toLowerCase()===path.toLowerCase()))stop();
  const id=op==='copy'||op==='save'?stableId(seed,'file'):source!.id;
  const previous=source&&repo.queries.resourceVersion(worldId,source.id,source.version);
  if(writing&&!/\.(md|txt|markdown)$/i.test(path))stop();
  const changes:Change[]=op==='delete'?[{type:'resource.delete',id}]:[{
    type:'resource.put',id,worldId,path,space:true,
    mime:writing?(/\.txt$/i.test(path)?'text/plain':'text/markdown'):previous!.mime,
    content:writing?Buffer.from(text!).toString('base64'):previous!.content,
    ...(!writing&&previous?.chunked!==undefined?{blobHash:previous.hash}:{}),
  }];
  const command={operationId:stableId(seed,'space'),worldId,baseRevision:state.revision,changes};
  repo.prepare(command,{actor:'agent',taskId:seed},targetId??undefined);
  const label={move:'移动或改名',copy:'复制文件',save:'另存短文',replace:'更新版本',archive:'归档文件',delete:'删除文件'}[op];
  return {entryId:id,title:source?.path??path,command,reads,items:[{id:'space',label,
    before:source?source.path+' · v'+source.version:'',
    after:op==='delete'?'从空间移除，保留版本历史':path+(text?'\n'+text:'')}]};
}
