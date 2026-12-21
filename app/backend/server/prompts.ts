import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../core/errors.ts';
import { defaults } from './prompt-defaults.ts';
import { parameters, parseUnique, maxPromptBytes, type Features, type PromptFile, type PromptState, type PromptChange } from '../../contracts/prompts.ts';

const factory:Features = defaults;
const context = new AsyncLocalStorage<{features:Features; used?:Set<string>}>();
export function withPrompts<T>(features:Features,run:()=>T, used?:Set<string>){ return context.run({features,used},run); }
export function promptText<G extends keyof typeof defaults>(group:G, key:keyof typeof defaults[G] & string, args:Record<string,string|number>={}) {
  context.getStore()?.used?.add(group+'/'+key);
  const value=(context.getStore()?.features??factory)[group]![key];
  if(typeof value!=='string') throw new AppError('PROMPT_INVALID','缺少提示词，请检查设置。',422);
  return value.replace(/\{\{(\w+)\}\}/g,(_,name:string)=>{
    if(!Object.hasOwn(args,name)) throw new AppError('PROMPT_INVALID','缺少提示词参数 '+name,422);
    return String(args[name]);
  });
}
function invalid(message:string):never {throw new AppError('PROMPT_INVALID',message,422);}
function object(value:unknown):value is Record<string,unknown>{
  return !!value && typeof value==='object' && !Array.isArray(value);
}
export function validateChanges(input:unknown):asserts input is Features {
  if(!object(input) || !Object.keys(input).length) invalid('请选择要修改的功能。');
  for(const [group,fields] of Object.entries(input)){
    if(!Object.hasOwn(factory,group) || !object(fields)) invalid('未知功能或无效配置：'+group.slice(0,80));
    const base=factory[group]!;
    if(Object.keys(fields).some(k=>!Object.hasOwn(base,k))) invalid(group+' 包含未知编号。');
    for(const [key,original] of Object.entries(base)){
      const value=fields[key], path=group+'.'+key;
      if(typeof original==='boolean' && typeof value==='boolean') continue;
      if(typeof value!=='string'||typeof original!=='string'||!value.trim()||value.length>16000)
        invalid(path+' 不完整、为空、类型错误或超过 16000 字符。');
      if(/<\s*\/?script\b|javascript\s*:|\$\{|<%|\{\{/i.test(value.replace(/\{\{[a-zA-Z]\w*\}\}/g,'')) ||
        parameters(value).join()!==parameters(original).join()) invalid(path+' 含脚本或参数不匹配。');
    }
  }
}
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const encode=(file:PromptFile)=>JSON.stringify(file,null,2)+'\n';
const version=(file:PromptFile)=>digest(encode(file));
function decode(text:string, upgrade=false):PromptFile{
  let data:unknown;
  try {data=parseUnique(text);} catch(error){invalid(error instanceof SyntaxError?'配置不是有效 JSON。':'配置包含重复键。');}
  if(!object(data)||!Number.isSafeInteger(data.revision)||Number(data.revision)<1||!object(data.features)||
     Object.keys(data).some(k=>!['formatVersion','revision','features'].includes(k))) invalid('配置结构错误。');
  if(data.formatVersion!==1 && !(upgrade && data.formatVersion===0)) invalid('配置格式版本不支持，请核对程序版本。');
  const rows=data.features;
  if(data.formatVersion===0){
    for(const [group,fields] of Object.entries(factory)){
      if(Object.hasOwn(rows,group)&&!object(rows[group]))invalid('升级冲突：'+group);
      rows[group]={...fields,...rows[group] as object};
    }
  }
  validateChanges(rows);
  if(Object.keys(rows).length!==Object.keys(factory).length)invalid('缺少功能段，请恢复或补全配置。');
  return {formatVersion:1,revision:Number(data.revision),features:rows};
}
const stages=['creation.foundation','creation.refine'];
const compose=[...stages,'creation.workbench'];
const shared:PromptState['shared']={
  'creation.shared':compose,'creation.validation':compose,'creation.batches':stages,'creation.tools':compose,
  'creation.reading':stages,'creation.files':stages,'skill.ideation':compose,'skill.check':[...stages,'world.chat'],
  'shared.read':[...stages,'world.chat'],'world.policy':['world.chat'],'world.tools':['world.chat'],
  'wiki.feedback':['world.chat'],'wiki.tools':['world.chat'],'wiki.query':['world.chat'],
};
function atomic(path:string,text:string){
  const temp=path+'.'+randomUUID()+'.tmp';
  try {
    writeFileSync(temp,text,{flag:'wx',mode:0o600,flush:true});
    renameSync(temp,path);
  }finally{if(existsSync(temp))unlinkSync(temp);}
}
function load(path:string){
  if(statSync(path).size>maxPromptBytes) invalid('配置超过 1 MB。');
  return readFileSync(path,'utf8');
}
export class PromptStore {
  private path:string;
  private last?:PromptFile;
  constructor(private dir:string){
    this.path=join(dir,'prompts.json');
    // Directory creation may fail even when a verified version is readable.
    this.last=this.backup('.good');
    try{
      mkdirSync(join(dir,'prompt-versions'),{recursive:true});
      if(!existsSync(this.path) && !existsSync(this.path+'.good')) {
        atomic(this.path,encode({formatVersion:1,revision:1,features:factory}));
      }
      this.read();
    }catch{ /* The settings route remains available for diagnosis. */ }
  }
  private backup(suffix:string) {
    try{return decode(load(this.path+suffix));}catch{return undefined;}
  }
  private snapshot(file:PromptFile){
    const path=join(this.dir,'prompt-versions',version(file)+'.json');
    if(!existsSync(path))atomic(path,encode(file));
    else if(version(decode(load(path)))!==version(file)) invalid('配置副本不一致。');
  }
  pinned(id:string){
    try{
      if(/^[0-9a-f]{64}$/.test(id)){
        const file=decode(load(join(this.dir,'prompt-versions',id+'.json')));
        if(version(file)===id)return file.features;
      }
    }catch{ /* Do not silently resume using the current configuration. */ }
    throw new AppError('PROMPT_MISSING','原任务配置副本丢失或损坏，请恢复副本后继续。',503);
  }
  private remember(file:PromptFile){
    if(this.last && version(this.last)===version(file))return;
    this.snapshot(file);
    if(this.last)atomic(this.path+'.previous',encode(this.last));
    atomic(this.path+'.good',encode(file));
    this.last=file;
  }
  read():PromptState{
    let problem:string|undefined,token='missing';
    try{
      const stat=statSync(this.path);
      token=stat.size+'-'+stat.mtimeMs;
      const text=load(this.path);
      token=digest(text);
      const file=decode(text,true);
      if((JSON.parse(text) as {formatVersion:number}).formatVersion===0){
        atomic(this.path+'.v0-'+randomUUID(),text);
        file.revision++;
        atomic(this.path,encode(file));
        token=version(file);
      }
      this.remember(file);
    }catch(e){problem=e instanceof AppError?e.message:'无法读取或备份提示词，请检查文件和目录权限。';}
    return {active:this.last,token,problem,version:this.last && version(this.last),previous:this.backup('.previous')?.features,defaults:factory,shared};
  }
  pin(){
    const {active,version:id}=this.read();
    if(!active||!id)invalid('提示词不可用，请先在设置中修复。');
    this.snapshot(active);
    return id;
  }
  change({changes,token}:PromptChange,save:boolean){
    const state=this.read();
    if(token!==state.token)throw new AppError('PROMPT_CONFLICT','配置已变更，请保留草稿并比较最新版本。',409);
    validateChanges(changes);
    const next:PromptFile={formatVersion:1,revision:(state.active?.revision??0)+1,
      features:{...state.active?.features??factory,...changes}};
    const text=encode(next);
    if(Buffer.byteLength(text)>maxPromptBytes)invalid('合并后的配置超过 1 MB。');
    decode(text);
    if(!save)return {...state,active:next,version:version(next)};
    try{
      this.snapshot(next);
      if(state.problem && existsSync(this.path)){
        if(statSync(this.path).size>maxPromptBytes) invalid('请先移走超大配置文件，再恢复。');
        atomic(this.path+'.broken-'+randomUUID(),load(this.path));
      }
      if(state.active)atomic(this.path+'.previous',encode(state.active));
      if(this.read().token!==token)throw new AppError('PROMPT_CONFLICT','文件已被外部修改，请重新比较。',409);
      atomic(this.path,text);
      this.last=next;
      try{atomic(this.path+'.good',text);}catch{ return {...this.read(),problem:'配置已生效，但最近可用副本更新失败。'}; }
      return this.read();
    }catch(error){
      if(error instanceof AppError)throw error;
      throw new AppError('PROMPT_WRITE','保存失败，请检查目录写入权限，原配置保留。',503);
    }
  }
}
