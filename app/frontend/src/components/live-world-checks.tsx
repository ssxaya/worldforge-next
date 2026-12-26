import {useLanguage} from '../language.tsx';
import { useId, useRef, useState } from 'react';
import type { AgentAction, AgentTask } from '../../../contracts/collaboration.ts';
import type { WorldCheckFinding, WorldEvidence } from '../../../contracts/world-agent.ts';
import { api } from '../api.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { errorText, useWorkspaceRead } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { LiveTaskCard } from './live-collaboration.tsx';
import { Page } from './workspace-pages.tsx';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';
import { Label } from './ui/label.tsx';
import { Textarea } from './ui/textarea.tsx';

function CheckEdit({ taskId, finding, findingIndex }: { taskId: string; finding: WorldCheckFinding; findingIndex: number }) {
  const { act, view } = useLiveCollaboration();
  const {t}=useLanguage();
  const [start,setStart]=useState<number>();
  const suggestion = finding.suggestion;
  const source = suggestion && finding.evidence?.[suggestion.evidenceIndex];
  const [replacement, setReplacement] = useState(suggestion?.replacement ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = useId();
  const pending = useRef<{ id: string; text: string } | undefined>(undefined);
  if (!source || !suggestion) return null;
  if (!finding.coverage) return <p>{t('checkAgain')}</p>;
  const { evidenceIndex } = suggestion;
  const key=JSON.stringify([replacement,start]);
  const applied = view?.tasks.find(item => item.id === pending.current?.id || item.checkEdit?.checkId === taskId &&
    item.checkEdit.findingIndex === findingIndex && item.checkEdit.evidenceIndex === evidenceIndex && item.checkEdit.start===start && item.checkEdit.replacement === replacement);
  async function save() {
    if (busy || applied) return;
    if (pending.current?.text !== key) pending.current = { id: crypto.randomUUID(), text: key };
    setBusy(true); setError('');
    try { await act({ type: 'task.check-apply', id: pending.current.id, edit: { checkId: taskId, findingIndex, evidenceIndex, replacement, start } }); }
    catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  return <details className="space-y-2">
    <summary>编辑或采纳修改建议</summary>
    <p>{source.path} · v{source.version}</p>
    {finding.choices && <fieldset disabled={busy}><legend>{t('checkSelect')}</legend>
      {finding.choices.map(choice=><label key={choice.start} className="block">
        <input type="radio" name={label} checked={start===choice.start} onChange={()=>{pending.current=undefined;setStart(choice.start);}}/>
        {choice.start+1} · {choice.context}</label>)}</fieldset>}
    <blockquote className="live-notes">{source.excerpt}</blockquote>
    <Label htmlFor={label}>替换文字</Label>
    <Textarea id={label} value={replacement} maxLength={8000} disabled={busy} onChange={event => setReplacement(event.target.value)} />
    {applied ? <a className="source-link" href={pathFor(source.worldId, 'tasks', applied.id)}>查看修改任务</a> :
      <Button type="button" size="sm" disabled={busy || replacement === source.excerpt || (!!finding.choices && start===undefined)} onClick={() => void save()}>按授权应用</Button>}
    {error && <p role="alert">{error}</p>}
  </details>;
}

export function EvidenceList({ evidence, navigate }: { evidence: WorldEvidence[]; navigate?: (route: string) => void }) {
  if (!evidence.length) return null;
  return <ul className="min-w-0 space-y-2 wrap-anywhere" aria-label="原文证据">
    {evidence.map(item => <li key={`${item.resourceId}:${item.version}:${item.start}:${item.end}`}>
      <a className="source-link break-all" href={item.objectId ? pathFor(item.worldId, 'wiki', item.objectId) : pathFor(item.worldId, 'space', item.resourceId, item.version, item)} onClick={navigate ? event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault(); navigate(event.currentTarget.hash);
      } : undefined}>{item.path} · v{item.version} · 字符 {item.start + 1}–{item.end}{item.objectId && ' · 查看当前条目'}</a>
      <blockquote className="live-notes mt-1 whitespace-pre-wrap">{item.excerpt}</blockquote>
    </li>)}
  </ul>;
}

export function CheckFindings({ task, compact = false }: { task: AgentTask; compact?: boolean }) {
  const { act } = useLiveCollaboration();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const {t}=useLanguage();
  const check = task.worldAgent;
  if (check?.executor !== 'typescript-check-v1') return null;
  async function decide(decision: 'keep' | 'dismiss') {
    setBusy(true); setError('');
    try { await act({ type: 'task.check-decision', id: task.id, expectedVersion: task.version, decision }); }
    catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  return <div className="min-w-0 space-y-2">
    {check.findings?.map((finding, index) => <section key={`${finding.rule}:${index}`}>
      <p className="live-notes">{finding.message}</p>
      {!compact && finding.coverage?.map((c,i)=><p key={i}>{check.request.sources.findIndex(s=>s.resourceId===c.resourceId)+1} · {t('checkedSpan',{from:c.start+1,to:c.end,size:c.size})}</p>)}
      {!compact && finding.evidence && <EvidenceList evidence={finding.evidence.filter((_,i)=>!finding.choices || i!==finding.suggestion?.evidenceIndex)} />}
      {!compact && task.status === 'completed' && check.decision!=='dismiss' && <CheckEdit taskId={task.id} finding={finding} findingIndex={index} />}
    </section>)}
    {check.decision && <p>{check.decision === 'keep' ? '已记录保留分歧' : '已驳回检查结果'}</p>}
    {!compact && task.status === 'completed' && <div className="live-actions">
      <Button type="button" size="sm" variant="outline" disabled={busy || check.decision === 'keep'} onClick={() => void decide('keep')}>保留分歧</Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy || check.decision === 'dismiss'} onClick={() => void decide('dismiss')}>驳回结果</Button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function CheckProposal({ task, modelRevision, navigate }: { task: AgentTask; modelRevision?: number; navigate: (route: string) => void }) {
  const { view, act } = useLiveCollaboration();
  const requestId = useRef<string | undefined>(undefined);
  const sending = useRef(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const world = task.worldAgent;
  if (world?.executor !== 'agents-sdk-v1' || !world.reply?.check) return null;
  const { check } = world.reply;
  const existing = view?.tasks.find(item => item.worldAgent?.executor === 'typescript-check-v1' && item.worldAgent.request.proposalId === task.id);
  async function decline() {
    if (sending.current) return;
    sending.current = true; setBusy(true); setError('');
    try { await act({ type: 'task.decline-check', id: task.id, expectedVersion: task.version }); }
    catch (error) { setError(errorText(error)); }
    finally { sending.current = false; setBusy(false); }
  }
  async function start() {
    if (sending.current || modelRevision === undefined) return;
    sending.current = true; setBusy(true); setError('');
    requestId.current ??= crypto.randomUUID();
    try {
      await act({ type: 'task.world-check', id: requestId.current, sessionId: task.sessionId,
        request: { ...check, worldId: world!.request.worldId, proposalId: task.id, expectedModelRevision: modelRevision } });
    } catch (error) { setError(errorText(error)); }
    finally { sending.current = false; setBusy(false); }
  }
  return <section className="assistant-task-state" data-task-id={existing?.id} aria-label="一致性检查提议">
    <p>{check.question}</p>
    {existing ? <a className="source-link" href={pathFor(world.request.worldId, 'space', 'checks')} onClick={event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault(); navigate(event.currentTarget.hash);
    }}>在检查页查看</a> : world.checkDeclined ? <span role="status">已拒绝这次检查提议</span> :
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy || modelRevision === undefined || !view?.worldAgentEnabled} onClick={() => void start()}>同意并开始检查</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void decline()}>拒绝提议</Button>
      </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function LiveWorldChecks({ worldId, active, revision }: { worldId: string; active: boolean; revision: number }) {
  const { view, act } = useLiveCollaboration();
  const {t}=useLanguage();
  const files = useWorkspaceRead(worldId, () => api.files(worldId), active, revision);
  const model = useWorkspaceRead('model-settings', api.modelSettings, active, revision);
  const [question, setQuestion] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const questionId = useId();
  const sending = useRef(false);
  const pending = useRef<{ key: string; action: Extract<AgentAction, { type: 'task.world-check' }> } | undefined>(undefined);
  const checks = view?.tasks.filter(task => task.worldAgent?.executor === 'typescript-check-v1' && task.worldAgent.request.worldId === worldId) ?? [];
  const sources = files.data?.files.filter(file => chosen.includes(file.id)).map(({ id, version }) => ({ resourceId: id, version })) ?? [];
  async function start() {
    if (sending.current || !view?.worldAgentEnabled || !model.data?.configured || !question.trim() || sources.length<2) return;
    const request = { worldId, question: question.trim(), sources, expectedModelRevision: model.data.revision };
    const key = JSON.stringify(request);
    if (pending.current?.key !== key) pending.current = { key, action: { type: 'task.world-check', id: crypto.randomUUID(), sessionId: crypto.randomUUID(), request } };
    const { action } = pending.current;
    sending.current = true; setBusy(true); setError('');
    try {
      await act({ type: 'session.create', id: action.sessionId, name: '空间检查' });
      await act(action);
      setQuestion(''); setChosen([]); pending.current = undefined;
    } catch (error) { setError(errorText(error)); }
    finally { sending.current = false; setBusy(false); }
  }
  return <Page title="一致性检查">
    {view?.worldAgentEnabled === false && <p>新检查暂不可用。</p>}
    {view?.worldAgentEnabled && <form className="workspace-section space-y-3 p-(--card-spacing)" onSubmit={event => { event.preventDefault(); void start(); }}>
      <Label htmlFor={questionId}>要核对的问题</Label>
      <Input id={questionId} value={question} disabled={busy} onChange={event => setQuestion(event.target.value)} maxLength={4000} />
      <fieldset className="min-w-0 space-y-1 wrap-anywhere" disabled={busy}>
        <legend>对照资料</legend><p>{t('checkScope')}</p>
        {files.data?.files.filter(file => /\.(txt|md|markdown|pdf|docx)$/i.test(file.path)).map(file =>
          <label key={file.id} className="flex items-baseline gap-2 break-all"><input className="shrink-0" type="checkbox" checked={chosen.includes(file.id)}
            disabled={!chosen.includes(file.id) && chosen.length >= 12}
            onChange={event => setChosen(current => event.target.checked ? [...current, file.id] : current.filter(id => id !== file.id))} />{file.path} · v{file.version}</label>)}
      </fieldset>
      <Button size="sm" disabled={busy || !question.trim() || sources.length<2 || !model.data?.configured}>开始检查</Button>
      {model.data && !model.data.configured && <p><a href={pathFor(worldId, 'settings', 'model')}>连接模型</a>后可比较资料含义。</p>}
    </form>}
    {(error || files.error || model.error) && <p role="alert">{error || files.error || model.error}</p>}
    {checks.length === 0 && <p className="panel-empty">暂无检查记录。</p>}
    {[...checks].reverse().map(task => <LiveTaskCard key={task.id} task={task}><CheckFindings task={task} /></LiveTaskCard>)}
  </Page>;
}
