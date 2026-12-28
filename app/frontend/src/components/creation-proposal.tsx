import { useProposalSession } from './proposal-session.tsx';
import {useLanguage} from '../language.tsx';
import { BookOpen, ChevronDown, ChevronUp, FileText, Network } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog.tsx';
import { SettingsSelect } from './settings-select.tsx';
import { useLayoutEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ApiClientError } from '../../../client/index.ts';
import type { AgentAction, AgentTask } from '../../../contracts/collaboration.ts';
import type { CreationBasis, CreationStructure, SourceQuote } from '../../../contracts/creation-chat.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { api } from '../api.ts';
import { errorText, useWorkspaceRead } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';
import { Textarea } from './ui/textarea.tsx';
import { ReworkPanel } from './rework-panel.tsx';

const empty: CreationStructure = { entries: [], relations: [] };

export function Basis({ value, quotes }: { value?: CreationBasis; quotes: SourceQuote[] }) {
  if (!value) return null;
  if (value.kind === 'candidate') return value.excerpt
    ? <small>引文未核实 · 模型提供的文字「{value.excerpt}」</small> : <small>创作候选</small>;
  const label = value.kind === 'source' ? `引用资料 ${(value.sourceIndex ?? 0) + 1}` : value.kind === 'idea' ? '本轮想法' : '当前蓝图';
  const quote = value.kind === 'source' && value.sourceIndex !== undefined ? quotes[value.sourceIndex] : undefined;
  if (quote) {
    const selection = value.start !== undefined && value.end !== undefined ? { start: value.start, end: value.end } : undefined;
    return <small><a href={pathFor(quote.worldId, 'space', quote.resourceId, quote.version, selection)}>{label}</a> · {value.excerpt}</small>;
  }
  return <small>{label} · {value.excerpt}</small>;
}

function ProposedStructure({ structure, quotes }: { structure: CreationStructure; quotes: SourceQuote[] }) {
  const names = new Map(structure.entries.map(entry => [entry.key, entry.title]));
  return <>
    {structure.entries.length > 0 && <ul aria-label="条目建议">{structure.entries.map(entry => <li key={entry.key}>
      <strong>{entry.title}</strong>{entry.concept && <p>{entry.concept}{entry.existingId && ' · 已有条目'}</p>}<Basis value={entry.basis} quotes={quotes} />{entry.body && <p className="live-notes">{entry.body}</p>}
      {entry.fields?.map((field, i) => <p key={i}>{field.name} · {field.value}</p>)}
    </li>)}</ul>}
    {structure.relations.length > 0 && <ul aria-label="关系建议">{structure.relations.map((relation, i) => <li key={i}>
      {names.get(relation.source)} → {relation.title} → {names.get(relation.target)}
      <Basis value={relation.basis} quotes={quotes} />
    </li>)}</ul>}
    {!!structure.openQuestions?.length && <ul aria-label="待决定的问题">{structure.openQuestions.map((question, i) => <li key={i}>{question}</li>)}</ul>}
  </>;
}

function SuggestionPreview({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const id = useId();
  const [long, setLong] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const node = body.current!;
    const observer = new ResizeObserver(() => setLong(node.scrollHeight > 232));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return <div className="suggestion-preview">
    <div id={id} className="suggestion-clip" data-collapsed={long && !expanded || undefined}
      onFocusCapture={() => setExpanded(true)}>
      <div ref={body} className="suggestion-summary">{children}</div>
    </div>
    {long && <Button size="xs" type="button" variant="ghost" aria-controls={id} aria-expanded={expanded}
      onClick={event => {
        if (expanded) event.currentTarget.parentElement?.scrollIntoView({ block: 'start' });
        setExpanded(!expanded);
      }}>{expanded ? <ChevronUp /> : <ChevronDown />}{expanded ? '收起' : '查看更多'}</Button>}
  </div>;
}

function VersionEditor({ task, onAdopt, batch, readOnly }: { task: AgentTask; batch?: number; onAdopt?(): void; readOnly?: boolean }) {
  return <ReworkPanel task={task} batch={batch} readOnly={readOnly} renderEditor={(draft, versionId) =>
    <ProposalEditor key={versionId ?? task.id} task={{ ...task, conversation: { ...task.conversation!, reply: {
      ...task.conversation!.reply!, blueprint: draft.blueprint, structure: draft.structure,
    } } }} onAdopt={onAdopt} batch={batch} versionId={versionId} />} />;
}

type ProposalField=NonNullable<CreationStructure['entries'][number]['fields']>[number];
function FieldDecision({world,id,field,update}:{world:string;id:string;field:ProposalField;update:(value:ProposalField)=>void}){
  const {t}=useLanguage();
  const detail=useWorkspaceRead(world+':'+id,()=>api.entry(world,id,true));
  if(!detail.data) return detail.error?<p role="alert">{detail.error}</p>:null;
  const {object,definitions}=detail.data;
  const named=definitions.filter(d=>!d.system&&d.name===field.name);
  const bound=named.filter(d=>Object.hasOwn(object.fields,d.id));
  const options=bound.length?bound:named;
  const selected=options.length===1?options[0]:options.find(d=>d.id===field.fieldId);
  const old=selected && object.fields[selected.id];
  const next=!old ? [] : field.operation==='remove'?old.filter(v=>v!==field.value)
    :field.operation==='replace'?[field.value]:field.operation==='fill'||old.includes(field.value)?old:[...old,field.value];
  return <>
    {options.length>1&&<label>{t('pickField')}<select value={field.fieldId??''} onChange={e=>update({...field,fieldId:e.target.value||undefined,operation:undefined})}>
      <option value="">{t('selectField')}</option>
      {options.filter(d=>d.type==='text'&&!d.marks.length).map(d=><option key={d.id} value={d.id}>{d.name} · {d.scope} · {d.id}</option>)}
    </select></label>}
    {old?.length && selected?.type==='text' && !selected.marks.length ? <>
      <p>{t('existingValues')} {JSON.stringify(old)}</p>
      <label>{t('fieldMode')}<select value={field.operation??'append'} onChange={e=>update({...field,fieldId:selected.id,operation:e.target.value as ProposalField['operation']})}>
        <option value="append">{t('appendValue')}</option><option value="fill">{t('fillOnly')}</option>
        <option value="replace">{t('replaceAllValues')}</option><option value="remove">{t('removeMatching')}</option>
      </select></label>
      <p>{t('finalValues')} {JSON.stringify(next)}</p>
    </>:null}
  </>;
}

function ProposalEditor({ task, onAdopt, batch, versionId }: { task: AgentTask; batch?: number; onAdopt?(): void; versionId?: string }) {
  const reply = task.conversation!.reply!;
  const { act, view } = useLiveCollaboration();
  const awaitingWrite = !!reply.batchCount || batch !== undefined
    ? view?.tasks.some(item => item.adoption?.proposalId === task.id && !item.receipt &&
      !['failed', 'conflict', 'cancelled'].includes(item.status)) : false;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const pane = useRef<HTMLDivElement>(null);
  const session = useProposalSession();
  const editorId = task.id + ':' + (batch ?? 'all');
  const version = editorId + ':' + (versionId ?? '');
  const [local, setLocal] = useState({blueprint:reply.blueprint ?? '', structure:reply.structure ?? empty});
  const form = session?.forms.get(version) ?? local;
  const {blueprint, structure} = form;
  function update(next:typeof form) {
    if (session) session.update(version,next); else setLocal(next);
  }
  const setBlueprint = (value:string) => update({...form,blueprint:value});
  const setStructure = (change:(old:CreationStructure)=>CreationStructure) => update({...form,structure:change(structure)});
  const target = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!session) return;
    session.register(editorId,{version,original:local,open(key) { target.current = key; setOpen(true); }});
    return () => { session.register(editorId); };
  }, [session?.register,editorId,version,local]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<Extract<AgentAction, { type: 'task.adopt' }> | undefined>(undefined);
  const showBlueprint = batch === undefined && !task.conversation?.workbench;
  const sections = [
    ...(showBlueprint ? [{ name: '建议蓝图', icon: BookOpen }] : []),
    ...structure.entries.map((entry, i) => ({ name: entry.title || '条目 ' + (i + 1), icon: FileText })),
    ...structure.relations.map((relation, i) => ({ name: relation.title || '关系 ' + (i + 1), icon: Network })),
  ];
  function jump(index: number) {
    const target = pane.current?.children.item(index);
    if (!(target instanceof HTMLElement)) return;
    target.scrollIntoView({ block: 'start' });
    target.querySelector<HTMLElement>('input,textarea,button')?.focus({ preventScroll: true });
    setActive(index);
  }
  const locked = busy || Boolean(pending.current);
  const hasChanges = Boolean(blueprint.trim() || structure.entries.length);
  const updateEntry = (index: number, entry: CreationStructure['entries'][number]) => setStructure(old => ({
    ...old, entries: old.entries.map((item, i) => i === index ? { ...entry, basis: undefined } : item),
  }));
  const updateRelation = (index: number, relation: CreationStructure['relations'][number]) => setStructure(old => ({
    ...old, relations: old.relations.map((item, i) => i === index ? { ...relation, basis: undefined } : item),
  }));
  async function apply() {
    if (busy || awaitingWrite) return;
    pending.current ??= { type: 'task.adopt', id: crypto.randomUUID(), proposalId: task.id, batch,
      versionId: manual ? undefined : versionId, blueprint: blueprint.trim() || undefined,
      structure: versionId && !manual ? reply.structure : structure };
    setBusy(true); setError('');
    try { await act(pending.current); pending.current = undefined; setOpen(false); onAdopt?.(); }
    catch (cause) {
      if (cause instanceof ApiClientError && cause.status < 500) pending.current = undefined;
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  // SSE replaces the entire task snapshot even when the editor did not change.
  const manual = blueprint !== (reply.blueprint ?? '') || JSON.stringify(structure) !== JSON.stringify(reply.structure ?? empty);
  return <Dialog open={open} onOpenChange={next => { if (!busy) { setOpen(next); setActive(0); } }}>
    <DialogTrigger asChild><Button className="justify-self-start" variant="outline" size="sm">编辑并采纳建议</Button></DialogTrigger>
    <DialogContent onOpenAutoFocus={event => {
      if (!target.current) return;
      const index = structure.entries.findIndex(entry => entry.key === target.current);
      target.current = undefined;
      if (index >= 0) { event.preventDefault(); jump(index + Number(showBlueprint)); }
    }} className="proposal-dialog" aria-describedby={undefined} showCloseButton={!busy}>
      <DialogHeader><DialogTitle>编辑并采纳建议{batch !== undefined && ' · 第 ' + (batch + 1) + ' 批'}</DialogTitle></DialogHeader>
      <form className="proposal-layout" onSubmit={event => { event.preventDefault(); void apply(); }}>
        <nav aria-label="建议目录">
          {sections.map(({ name, icon: Icon }, i) => <Button key={i} type="button" variant="ghost" size="sm"
            title={name} aria-current={i === Math.min(active, sections.length - 1) ? 'true' : undefined}
            onClick={() => jump(i)}><Icon /><span>{name}</span></Button>)}
        </nav>
        <div className="proposal-pane" ref={pane} onFocusCapture={event => {
          const index = Array.from(event.currentTarget.children).findIndex(child => child.contains(event.target));
          if (index >= 0) setActive(index);
        }}>
      {showBlueprint && <div className="proposal-blueprint">
        <label>建议蓝图<Textarea value={blueprint} disabled={locked} maxLength={64000} onChange={event => setBlueprint(event.target.value)} /></label>
        {blueprint && <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={() => setBlueprint('')}>移除蓝图建议</Button>}
      </div>}
      {structure.entries.map((entry, i) => <fieldset key={entry.key} className="live-box" disabled={locked}>
        <legend>{entry.existingId ? '复用已有条目' : '拟新增条目'} {i + 1}</legend>
        {entry.basis?.kind==='candidate' && entry.basis.excerpt && <Basis value={entry.basis} quotes={[]} />}
        <label>条目名称<Input required readOnly={Boolean(entry.existingId)} value={entry.title} maxLength={120} onChange={event => updateEntry(i, { ...entry, title: event.target.value })} /></label>
        {entry.concept && <label>概念类型<Input required value={entry.concept} maxLength={80} onChange={event => updateEntry(i, { ...entry, concept: event.target.value })} /></label>}
        {!entry.existingId && <label>正文<Textarea value={entry.body ?? ''} maxLength={4000} onChange={event => updateEntry(i, { ...entry, body: event.target.value })} /></label>}
        {entry.fields?.map((field, j) => <div key={j} className="grid gap-1">
          <label>字段名称<Input required value={field.name} maxLength={80} onChange={event => updateEntry(i, { ...entry, fields: entry.fields!.map((item, k) => k === j ? { ...item, name: event.target.value,fieldId:undefined,operation:undefined } : item) })} /></label>
          {entry.existingId && <FieldDecision world={task.conversation!.worldId} id={entry.existingId} field={field}
            update={value=>updateEntry(i,{...entry,fields:entry.fields!.map((item,k)=>k===j?value:item)})}/>}
          <label>字段值<Input required value={field.value} maxLength={1000} onChange={event => updateEntry(i, { ...entry, fields: entry.fields!.map((item, k) => k === j ? { ...item, value: event.target.value } : item) })} /></label>
          <Button type="button" variant="ghost" size="sm" onClick={() => updateEntry(i, {
            ...entry, fields: entry.fields?.filter((_, index) => index !== j),
          })}>移除此字段建议</Button>
        </div>)}
        <Button type="button" variant="ghost" size="sm" onClick={() => setStructure(old => ({ ...old, entries: old.entries.filter(item => item.key !== entry.key), relations: old.relations.filter(item => item.source !== entry.key && item.target !== entry.key) }))}>移除此条目及关联建议</Button>
      </fieldset>)}
      {structure.relations.map((relation, i) => <fieldset className="live-box" key={i} disabled={locked}>
        <legend>拟新增关系 {i + 1}</legend>
        {relation.basis?.kind==='candidate' && relation.basis.excerpt && <Basis value={relation.basis} quotes={[]} />}
        <label>关系名称<Input required value={relation.title} maxLength={120} onChange={event => updateRelation(i, { ...relation, title: event.target.value })} /></label>
        {(['source', 'target'] as const).map(key => <SettingsSelect key={key} label={key === 'source' ? '起点' : '终点'}
          disabled={locked} value={relation[key]} onChange={value => updateRelation(i, { ...relation, [key]: value })}
          options={structure.entries.map(entry => ({ value: entry.key, label: entry.title }))} />)}
        <Button type="button" variant="ghost" size="sm" onClick={() => setStructure(old => ({ ...old, relations: old.relations.filter((_, index) => index !== i) }))}>移除此关系建议</Button>
      </fieldset>)}
        {!sections.length && <p>已移除全部建议。</p>}
        </div>
        <footer>
      {manual && versionId && <p>将按手工编辑稿申请写入，原返工版本仍保留。</p>}
      {error && <p role="alert">{error}</p>}
      {awaitingWrite && <p>上一笔采纳仍在等待写入，收到回执后可继续提交。</p>}
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>暂时关闭</Button>
      <Button type="submit" size="sm" disabled={busy || awaitingWrite || !hasChanges}>{pending.current ? '核对并重试原申请' : '采纳并申请写入'}</Button>
        </footer>
      </form>
    </DialogContent>
  </Dialog>;
}

function Batches({ task, onAdopt }: { task: AgentTask; onAdopt?(): void }) {
  const {view} = useLiveCollaboration();
  const [part, setPart] = useState(0);
  const conversation = task.conversation!;
  const reply = conversation.reply!;
  const count = reply.batchCount!;
  const { data, error, retry } = useWorkspaceRead(task.id + ':' + part, () => api.spaceBatch(task.id,part));
  const adopted = view?.tasks.findLast(t => t.adoption?.proposalId === task.id && t.adoption.batch === part && !['failed','conflict','cancelled'].includes(t.status));
  return <section aria-label="分批整理结果">
    <h3>完整整理 · {count} 批</h3>
    {reply.coverage !== undefined && <p>已读 {reply.coverage} 字符</p>}
    {reply.candidateCount !== undefined && <p>提取 {reply.candidateCount} 个条目候选（含同名），请对照原文核实。</p>}
    <p>同一任务已采纳的同名条目会合并，只补充空缺字段和新关系，保留原正文。不同对象请先改名。</p>
    <div className="live-actions">
      <Button size="sm" variant="outline" disabled={!part} onClick={() => setPart(part-1)}>上一批</Button>
      <label>第 <input type="number" className="w-20" min={1} max={count} key={part} defaultValue={part+1}
        onBlur={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 1 && n <= count) setPart(n-1); else e.target.value = String(part+1); }}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} /> 批</label>
      <Button size="sm" variant="outline" disabled={part+1 >= count} onClick={() => setPart(part+1)}>下一批</Button>
    </div>
    {error && <Button variant="ghost" onClick={retry}>{error} · 重试</Button>}
    {data && <>
      <p>{data.path} · {data.start+1}–{data.end}</p><SuggestionPreview key={part}><p>{data.notes}</p>
      <ProposedStructure structure={data.structure} quotes={conversation.quotes} /></SuggestionPreview>
      {adopted && <a href={pathFor(conversation.worldId,'tasks',adopted.id)}>{adopted.receipt ? '本批已采纳' : '查看写入进度'}</a>}
      {data.structure.entries.length > 0 && <VersionEditor key={part} readOnly={!!adopted} batch={part} task={{...task,conversation:{...conversation,
          reply:{message:data.notes,structure:data.structure,basedOnRevision:reply.basedOnRevision}}}} onAdopt={onAdopt} />}
    </>}
  </section>;
}

export function CreationProposal({ task, editable = false, onAdopt }: { task: AgentTask; editable?: boolean; onAdopt?(): void }) {
  const conversation = task.conversation;
  const { view } = useLiveCollaboration();
  const reply = conversation?.reply;
  if (!conversation || !reply) return null;
  const adopted = view?.tasks.findLast(item => item.adoption?.proposalId === task.id && item.adoption.batch === undefined && !['cancelled', 'conflict', 'failed'].includes(item.status));
  return <>
    {!!reply.reviewNotes?.length && !adopted?.receipt && <section className="live-box" aria-label="待核实候选">
      <h3>请核对候选内容</h3>
      <p>{conversation.bodyEnabled && "缺失正文可手填，留空采纳将仅保留该条目的框架。"}这些建议尚未写入。你可以在下方编辑或移除条目和关系，再申请采纳。</p>
      <ul>{reply.reviewNotes.map((note,i)=><li key={i}>{note}</li>)}</ul>
    </section>}
    <SuggestionPreview>
    {conversation.phase && reply.blueprint && <section aria-label="世界雏形"><h3>世界雏形</h3><p className="live-notes">{reply.blueprint}</p></section>}
    {reply.assessment && <section aria-label="雏形完成情况"><h4>已形成的结构</h4><ul>{reply.assessment.established.map((text, i) => <li key={i}>{text}</li>)}</ul>
      {reply.assessment.deferred.length > 0 && <><h4>可稍后完善</h4><ul>{reply.assessment.deferred.map((text, i) => <li key={i}>{text}</li>)}</ul></>}
    </section>}
    {conversation.quotes.length > 0 && <ul aria-label="建议依据">{conversation.quotes.slice(0,20).map((quote, i) => <li key={i}>
      <a href={pathFor(quote.worldId, 'space', quote.resourceId, quote.version, quote.start !== undefined && quote.end !== undefined ? { start: quote.start, end: quote.end } : undefined)}>引用资料 {i + 1} · v{quote.version}</a>
    </li>)}</ul>}
    {conversation.quotes.length > 20 && <p>共 {conversation.quotes.length} 份材料，列出前 20 份。可通过条目依据查看对应原文。</p>}
    {reply.structure && !adopted?.receipt && <ProposedStructure structure={reply.structure} quotes={conversation.quotes} />}
    </SuggestionPreview>
    {editable && !!reply.batchCount && <Batches task={task} onAdopt={onAdopt} />}
    {adopted && <p className="wiki-note">{adopted.receipt ? '建议已采纳' : '已申请写入，可在右侧处理授权。'}</p>}
    {adopted && <a href={pathFor(conversation.worldId, 'tasks', adopted.id)}>查看采纳任务</a>}
    {editable && reply.basedOnRevision !== undefined && (reply.blueprint || !!reply.structure?.entries.length) && <VersionEditor key={task.id} readOnly={!!adopted} task={task} onAdopt={onAdopt} />}
  </>;
}
