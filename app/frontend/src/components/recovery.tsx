import {useLanguage} from '../language.tsx';
import { useEffect, useRef, useState } from 'react';
import { ApiClientError } from '../../../client/index.ts';
import type { AgentTask } from '../../../contracts/collaboration.ts';
import type { RecoveryRequest, RecoveryResult, RecoveryScope } from '../../../contracts/recovery.ts';
import { api, WORKSPACE_CHANGED } from '../api.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { pathFor } from '../world.ts';
import {recoveryErrors,zh,type Message} from '../i18n.ts';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog.tsx';
import '../styles/recovery.css';

type RecoveryItem = RecoveryResult['items'][number];
type Navigation = { navigate?(route: string): void };
type ScopeProps = Navigation & { worldId: string; scope: RecoveryScope; partial?: boolean; label: string; origin: string };
const itemKey = (item: RecoveryItem) => item.id + ':' + (item.fieldId ?? '');
function reason(e:unknown):Message {
  const key=e instanceof ApiClientError?e.reason:undefined;
  return key && Object.hasOwn(recoveryErrors,key)?recoveryErrors[key]!:'failed';
}

export function CheckReceipts({ task, navigate }: Navigation & { task: AgentTask }) {
  const {t}=useLanguage();
  const { view } = useLiveCollaboration();
  if (task.worldAgent?.executor !== 'typescript-check-v1') return null;
  return view?.tasks.filter(item => item.sessionId === task.sessionId &&
    item.checkEdit?.checkId === task.id && item.receipt).map(item => <div key={item.id}>
    <p>{item.title} · {t('written',{revision:item.receipt!.revision})}</p>
    <TaskRecovery task={item} navigate={navigate} />
  </div>);
}

export function TaskRecovery({ task, navigate }: Navigation & { task: AgentTask }) {
  const {t}=useLanguage();
  const { view } = useLiveCollaboration();
  // Check edits intentionally omit their command. Use the exact parent check to scope the receipt.
  const parent = task.checkEdit && view?.tasks.find(item => item.id === task.checkEdit?.checkId && item.sessionId === task.sessionId);
  const worldId = task.wikiEdit?.worldId ?? task.command?.worldId ?? task.conversation?.worldId ?? parent?.worldAgent?.request.worldId;
  if (!task.receipt || !worldId) return null;
  const origin = task.title + ' · '+t('revision',{revision:task.receipt.revision});
  const props = { worldId, navigate, origin };
  return <div className="recovery-actions">
    <RecoveryButton {...props} label={t('undoTask')} scope={{ kind: 'task', id: task.id }} />
    <RecoveryButton {...props} label={t('undoOperation')} scope={{ kind: 'operation', id: task.receipt.operationId }} />
    <RecoveryButton {...props} label={t('undoPart')} scope={{ kind: 'task', id: task.id }} partial />
  </div>;
}

export function RecoveryButton(props: ScopeProps) {
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Never initiate a write on open or on selection changes. Mount a fresh preview for each opening.
  return <Dialog open={open} onOpenChange={value => { if (!submitting) setOpen(value); }}>
    <DialogTrigger asChild><Button type="button" variant="outline" size="sm">{props.label}</Button></DialogTrigger>
    {open && <DialogContent className="recovery-dialog" showCloseButton={false}>
      <RecoveryReview {...props} close={() => setOpen(false)} submitting={submitting} setSubmitting={setSubmitting} />
    </DialogContent>}
  </Dialog>;
}

function RecoveryReview({ worldId, scope, label, origin, partial, navigate, close, submitting, setSubmitting }: ScopeProps & {
  close(): void; submitting: boolean; setSubmitting(value: boolean): void;
}) {
  const {t,locale}=useLanguage();
  const [request] = useState<RecoveryRequest>(() => ({ worldId, scope, operationId: crypto.randomUUID() }));
  const [catalog, setCatalog] = useState<RecoveryResult>();
  const [selected, setSelected] = useState<string[] | undefined>(partial ? [] : undefined);
  const [error,setError]=useState<Message>();
  const [busy, setBusy] = useState(true);
  const [preview, setPreview] = useState<{ request: RecoveryRequest; result: RecoveryResult }>();
  const [uncertain, setUncertain] = useState(false);
  const sending = useRef(false);
  const [receipt, setReceipt] = useState<RecoveryResult['receipt']>();
  const body = useRef<HTMLDivElement>(null);
  const keys = new Set(selected);
  const selection = selected && catalog?.items.filter(item => keys.has(itemKey(item))).map(({ id, fieldId }) => ({ id, fieldId }));
  const previewing = Boolean(preview);
  async function read(input: RecoveryRequest, choosing = false) {
    setBusy(true);
    setError(undefined);
    setPreview(undefined);
    try {
      const result = await api.recover(input);
      if (!input.selection) setCatalog(result);
      if (!choosing) setPreview({ request: input, result });
      body.current?.scrollTo(0, 0);
    } catch (cause) {
      setError(reason(cause));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void read(request, partial); }, [request, partial]);

  async function submit() {
    if (!preview?.result.token || sending.current) return;
    sending.current = true;
    setSubmitting(true);
    setError(undefined);
    try {
      const result = await api.recover({ ...preview.request, confirm: preview.result.token });
      if (!result.receipt || result.receipt.operationId !== request.operationId) throw new Error('未收到本次恢复的回执。');
      setReceipt(result.receipt);
      setUncertain(false);
      window.dispatchEvent(new Event(WORKSPACE_CHANGED));
    } catch (cause) {
      if (cause instanceof ApiClientError && [400, 403, 404, 409, 413, 415, 422].includes(cause.status)) {
        setUncertain(false);
        setPreview(undefined);
        setCatalog(undefined);
        setSelected(partial ? [] : undefined);
        setError(reason(cause));
      } else {
        setUncertain(true);
        setError('uncertain');
      }
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  }

  function choose() {
    setSelected(selected ?? []);
    setPreview(undefined);
    setError(undefined);
    body.current?.scrollTo(0, 0);
  }
  const report = preview?.result ?? catalog;
  const translate=(key:string)=>Object.hasOwn(zh,key)?key as Message:'failed';
  function itemLabel(item:RecoveryItem){
    if(locale==='zh-CN'||!item.category)return item.label;
    return t(translate(item.category))+item.label.slice(item.label.split(' · ')[0]!.length);
  }
  function notice(message:string){
    const entry=report?.notices?.find(n=>n.message===message);
    if(!entry||locale==='zh-CN')return message;
    const {revision,label}=entry.args??{};
    const row=report?.items.find(i=>i.label===label);
    return t(translate(entry.key),{label:row?itemLabel(row):String(label??''),who:revision?t('revision',{revision}):t('later')});
  }
  function value(item:RecoveryItem,field:'before'|'after'){
    if(locale==='zh-CN')return item[field];
    if(item.category==='hidden'||item.category==='restricted')return t(item.category==='hidden'?'hiddenValue':'na');
    const parts=field==='before'?item.beforeDisplay:item.afterDisplay;
    return parts?.map(part=>part.key?t(translate(part.key),{version:part.version??0}):part.text).join('')??item[field];
  }
  return <>
    <DialogHeader>
      <DialogTitle>{label}</DialogTitle>
      <DialogDescription>{origin}{locale==='en'?'. ':'。'}{scope.kind==='session' && t('sessionOnly')} {t('confirmNote')}</DialogDescription>
    </DialogHeader>
    {receipt ? <div role="status">{t('recovered',{revision:receipt.revision})}</div> :
      <div className="recovery-scroll" ref={body} tabIndex={0}>
        {busy && <p role="status">{t('checking')}</p>}
        {!busy && report && <>
          <p>{t(previewing?'preview':'select')} · {t('currentRevision',{revision:report.revision})} · {t('items',{count:report.items.length})}</p>
          {report.warnings.map(message => <p className="recovery-warning" key={message}>{notice(message)}</p>)}
          {report.blockers.map(message => <p className="recovery-blocker" key={message}>{notice(message)}</p>)}
          {!report.items.length && !report.blockers.length && <p>{t('empty')}</p>}
          {report.items.map(item => {
            const key = itemKey(item);
            return <div className="recovery-item" key={key}>
              <label>
                {!previewing && <input type="checkbox" checked={keys.has(key)} disabled={item.state !== 'ready'}
                  onChange={event => setSelected(event.target.checked ? [...keys, key] : [...keys].filter(k => k !== key))} />}
                {itemLabel(item)} · {t(item.state)}
              </label>
              <dl><dt>{t('current')}</dt><dd>{value(item,'before')}</dd><dt>{t('restored')}</dt><dd>{value(item,'after')}</dd></dl>
            </div>;
          })}
        </>}
      </div>}
    {error && <p role="alert">{t(error)}</p>}
    <div className="recovery-actions">
      <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={close}>{t(receipt||uncertain?'close':'cancel')}</Button>
      {receipt ? <Button size="sm" asChild><a href={pathFor(worldId, 'history', 'changes', receipt.revision)} onClick={event => {
        const path = event.currentTarget.hash;
        close();
        if (navigate) { event.preventDefault(); navigate(path); }
      }}>{t('newHistory')}</a></Button> : !busy && <>
        {!uncertain && previewing && !!catalog?.items.length &&
          <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={choose}>{t('reselect')}</Button>}
        {!previewing && (!catalog
          ? <Button type="button" size="sm" onClick={() => void read(request, partial)}>{t('again')}</Button>
          : <Button type="button" size="sm" disabled={!selection?.length}
              onClick={() => void read({ ...request, selection })}>{t('selected',{count:keys.size})}</Button>)}
        {preview?.result.token && <Button type="button" size="sm" disabled={submitting} onClick={() => void submit()}>
          {t(submitting?'checkingNow':uncertain?'retryAction':'confirm')}
        </Button>}
      </>}
    </div>
  </>;
}
