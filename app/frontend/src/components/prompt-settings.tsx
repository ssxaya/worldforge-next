import {forwardRef, useEffect, useState} from 'react';
import {maxPromptBytes, parameters, parseUnique, type Features, type PromptState} from '../../../contracts/prompts.ts';
import {api} from '../api.ts';
import {errorText} from '../workspace-data.ts';
import {useDirtyGuard,type DirtyHandle} from '../hooks/useDirtyGuard.ts';
import {SettingsSelect} from './settings-select.tsx';
import {Button} from './ui/button.tsx';
import {Textarea} from './ui/textarea.tsx';
import {Input} from './ui/input.tsx';

const names:Record<string,string>={
  'creation.foundation':'世界构思 · 首次构思','creation.refine':'世界构思 · 继续构思','creation.workbench':'工作台提议',
  'creation.shared':'构思通用要求','creation.validation':'构思校验反馈','creation.batches':'构思分批',
  'creation.tools':'构思工具','creation.reading':'长稿阅读','creation.files':'资料读取工具',
  'skill.ideation':'构思技能','skill.check':'核对技能','shared.read':'版本读取',
  'world.chat':'世界助手','world.policy':'协作策略说明','world.tools':'世界查询工具',
  'wiki.tools':'Wiki 工具','wiki.feedback':'Wiki 核对反馈','wiki.query':'Wiki 查询参数',
  'world.review':'逐份核对','check.compare':'设定检查','connection.test':'连接测试',
  'proposal.rework':'局部返工','space.extract':'空间分批整理',
};
const labels:Record<string,string>={goal:'任务目标',opening:'开场要求',body:'正文要求',frame:'仅搭框架时',repair:'漏写补交',
  role:'角色与创作范围',phase:'阶段说明',basis:'依据和提问',assessment:'评估',reading:'材料读取',instructions:'生成要求',message:'测试消息（须返回 OK）',
  description:'用途说明',notes:'阅读笔记',bodyEnabled:'默认同时生成条目正文'};
const name=(id:string)=>names[id]??id;
function label(key:string,i:number){return labels[key]??(/\d+_?\d*$/.test(key)?'要求 '+(i+1):key);}
function display(row:Features[string]) {
  return Object.entries(row).map(([k,v],i)=><p key={k}><strong>{label(k,i)}</strong>　{typeof v==='boolean'?(v?'开启':'关闭'):v}</p>);
}
export function TaskPrompts({id}:{id:string}){
  const [result,setResult]=useState<Awaited<ReturnType<typeof api.taskPrompts>>>();
  const [error,setError]=useState('');
  return <details className="prompt-copy" onToggle={e=>{
    if(e.currentTarget.open && !result)void api.taskPrompts(id).then(setResult).catch(e=>setError(errorText(e)));
  }}>
    <summary>查看本次提示词</summary>
    {result?<><p>版本 {result.version.slice(0,12)} · 以下为任务读取的模板，保留参数名称。</p>
      {Object.entries(result.features).map(([group,fields])=><section key={group}><h4>{name(group)}</h4>{display(fields)}</section>)}</>:error||'正在读取…'}
  </details>;
}
const pick=(features:Features,groups:string[])=>Object.fromEntries(groups.map(k=>[k,features[k]!]));
export const PromptSettings=forwardRef<DirtyHandle,{active:boolean}>(function PromptSettings({active},ref){
  const [state,setState]=useState<PromptState>();
  const [group,setGroup]=useState('creation.foundation');
  const [draft,setDraft]=useState<Features[string]>();
  const [incoming,setIncoming]=useState<Features>();
  const [conflict,setConflict]=useState<PromptState>();
  const [selected,setSelected]=useState<string[]>([group]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const dirty=!!(draft||incoming);
  useDirtyGuard(ref,()=>dirty||busy);
  useEffect(()=>{
    if(!active||dirty||busy||state)return;
    let live=true;
    void api.prompts().then(s=>{if(live)setState(s);}).catch(e=>{if(live)setError(errorText(e));});
    return ()=>{live=false;};
  },[active,dirty,busy,state]);
  if(!state)return error?<p role="alert">{error} <Button onClick={()=>{setError('');void api.prompts().then(setState).catch(e=>setError(errorText(e)));}}>重试</Button></p>:<p>正在读取提示词…</p>;
  const current=state.active?.features??state.defaults;
  const fields=draft??current[group]!;
  const impacts=(id:string)=>state.shared[id]?.map(name).join('、');
  const common=Object.keys(state.shared).filter(id=>state.shared[id]!.includes(group));
  const choices=Object.keys(incoming??current);
  const output=JSON.stringify({formatVersion:1,features:pick(current,selected)},null,2);
  const clear=()=>{setDraft(undefined);setIncoming(undefined);setSelected([group]);setError('');setNotice('');setConflict(undefined);};
  function select(id:string){
    if(dirty&&!window.confirm('放弃未保存的修改或导入预览？'))return;
    clear();setGroup(id);setSelected([id]);
  }
  async function run(action:()=>Promise<void>){
    setBusy(true);setNotice('');setError('');
    try{await action();}
    catch(e){
      setError(errorText(e));
      if(e && typeof e==='object' && 'code' in e && e.code==='PROMPT_CONFLICT')
        setConflict(await api.prompts().catch(()=>undefined));
    }finally{setBusy(false);}
  }
  function save(changes:Features){
    void run(async()=>{
      const saved=await api.changePrompts({token:state!.token,changes},true);
      setState(saved);clear();setNotice('已保存到版本 '+saved.active!.revision+'，新任务立即使用。');
    });
  }
  function inspect(file:File){
    void run(async()=>{
      if(file.size>maxPromptBytes)throw new Error('文件超过 1 MB。');
      const value=parseUnique(await file.text()) as {formatVersion:number;features:Features};
      if(!value || value.formatVersion!==1 || !value.features || Object.keys(value).some(k=>!['formatVersion','features','revision'].includes(k)))
        throw new Error('无法识别提示词文件。');
      await api.changePrompts({token:state!.token,changes:value.features});
      setIncoming(value.features);setSelected([]);
    });
  }
  const checklist=<fieldset><legend>{incoming?'选择要合并的功能':'选择要分享的功能'}</legend>
    <Button size="sm" variant="ghost" onClick={()=>setSelected(selected.length===choices.length?[]:choices)}>{selected.length===choices.length?'全部取消':'全部选择'}</Button>
    {choices.map(id=><label key={id}><input type="checkbox" checked={selected.includes(id)}
      onChange={e=>setSelected(e.target.checked?[...selected,id]:selected.filter(k=>k!==id))}/>{name(id)}
      {impacts(id)&&<small>影响 {impacts(id)}</small>}</label>)}
  </fieldset>;
  return <section className="settings-section prompt-settings" aria-label="提示词管理">
    <p>{state.active?'生效版本 '+state.active.revision+' · '+state.version?.slice(0,12):'当前无可用配置'}　保存只影响新任务，操作权限仍由协作设置控制。</p>
    {state.problem&&<p role="alert">{state.problem} {state.active?'仍使用上方版本。':'当前显示出厂模板。'} 保存时保留损坏文件。</p>}
    <fieldset disabled={busy}>
      <SettingsSelect label="功能" value={group} disabled={busy} onChange={select}
        options={Object.keys(names).filter(k=>current[k]).map(value=>({value,label:name(value)}))}/>
      {impacts(group)&&<p>同时影响 {impacts(group)}</p>}
      {common.length>0&&<details><summary>查看共用要求（{common.length}）</summary>
        {common.map(id=><details className="prompt-copy" key={id}><summary>{name(id)}</summary>{display(current[id]!)}
          <Button variant="outline" onClick={()=>select(id)}>编辑{name(id)}</Button></details>)}</details>}
      {!incoming&&<>
        {Object.entries(fields).map(([key,value],i)=><div className="prompt-field" key={group+key}>
          {typeof value==='boolean'?<label><input type="checkbox" checked={value} onChange={e=>setDraft({...fields,[key]:e.target.checked})}/>{label(key,i)}</label>:
            <label>{label(key,i)}<Textarea maxLength={16000} rows={3} value={value} onChange={e=>setDraft({...fields,[key]:e.target.value})}/></label>}
          {typeof value==='string'&&parameters(String(state.defaults[group]![key])).length>0&&<small>保留参数 {parameters(String(state.defaults[group]![key])).map(k=>'{{'+k+'}}').join('、')}</small>}
          <details className="prompt-copy"><summary>对照出厂值</summary>{display({[key]:state.defaults[group]![key]!})}</details>
        </div>)}
        <div className="prompt-actions">
          <Button disabled={!draft&&!state.problem||!!conflict} onClick={()=>save({[group]:fields})}>保存此功能</Button>
          <Button variant="outline" onClick={()=>setDraft(state.defaults[group])}>恢复此功能默认值</Button>
          {state.previous&&<Button variant="outline" onClick={()=>setDraft(state.previous![group])}>取回此功能上版</Button>}
          {draft&&<Button variant="ghost" onClick={clear}>取消编辑</Button>}
        </div>
        {draft&&<p>修改尚未保存。核对后点击「保存此功能」。</p>}
      </>}
      {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
      {conflict&&<div className="prompt-copy"><h4>磁盘最新值</h4>
        {(incoming?selected:[group]).map(id=><section key={id}><strong>{name(id)}</strong>{display((conflict.active?.features??conflict.defaults)[id]!)}</section>)}
        <Button onClick={()=>{setState(conflict);setConflict(undefined);setError('');}}>保留草稿，按最新版本重新比较</Button></div>}
      {!dirty&&<>
        <details><summary>导出提示词</summary>
          <p>只导出选中的已保存要求。请先检查是否包含你写入的私人例子。</p>
          {checklist}
          <pre className="prompt-copy">{output}</pre>
          <Button disabled={!selected.length||!state.active} onClick={()=>{
            const url=URL.createObjectURL(new Blob([output],{type:'application/json'}));
            const a=document.createElement('a');a.download='worldforge-prompts.json';a.href=url;a.click();
            setTimeout(()=>URL.revokeObjectURL(url),1000);
          }}>下载所选功能</Button>
        </details>
        <label>导入提示词文件<Input type="file" accept=".json" onChange={e=>{
          const file=e.target.files?.[0];e.target.value='';if(file)inspect(file);
        }}/></label>
        <Button variant="ghost" onClick={()=>void run(async()=>{setState(await api.prompts());})}>重新读取配置</Button>
      </>}
      {incoming&&<section><h3>导入预览</h3><p>仅合并勾选的功能，不调用模型。</p>{checklist}
        {choices.map(id=><details className="prompt-copy" key={id}><summary>{name(id)} · 变更对照</summary>
          {Object.entries(incoming[id]!).filter(([k,v])=>v!==current[id]![k]).map(([k,v])=><div key={k}>
            <strong>当前</strong>{display({[k]:current[id]![k]!})}<strong>导入后</strong>{display({[k]:v})}</div>)}
        </details>)}
        <div className="prompt-actions"><Button disabled={!selected.length||!!conflict} onClick={()=>save(pick(incoming,selected))}>确认合并</Button>
          <Button variant="outline" onClick={clear}>取消导入</Button></div>
      </section>}
    </fieldset>
  </section>;
});
