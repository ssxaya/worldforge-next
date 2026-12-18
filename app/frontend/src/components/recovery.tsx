import { useEffect, useRef, useState } from 'react';
import { ApiClientError } from '../../../client/index.ts';
import type { AgentTask } from '../../../contracts/collaboration.ts';
import type { RecoveryRequest, RecoveryResult, RecoveryScope } from '../../../contracts/recovery.ts';
import { api, WORKSPACE_CHANGED } from '../api.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { pathFor } from '../world.ts';
import { errorText } from '../workspace-data.ts';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog.tsx';
import '../styles/recovery.css';

type RecoveryItem = RecoveryResult['items'][number];
type Navigation = { navigate?(route: string): void };
type ScopeProps = Navigation & { worldId: string; scope: RecoveryScope; partial?: boolean; label: string; origin: string };
const itemKey = (item: RecoveryItem) => item.id + ':' + (item.fieldId ?? '');
const states = { ready: '可恢复', blocked: '需处理', unchanged: '无需修改' };

export function CheckReceipts({ task, navigate }: Navigation & { task: AgentTask }) {
  const { view } = useLiveCollaboration();
  if (task.worldAgent?.executor !== 'typescript-check-v1') return null;
  return view?.tasks.filter(item => item.sessionId === task.sessionId &&
    item.checkEdit?.checkId === task.id && item.receipt).map(item => <div key={item.id}>
    <p>{item.title} · 已写入 · 版本 {item.receipt!.revision}</p>
    <TaskRecovery task={item} navigate={navigate} />
  </div>);
}

export function TaskRecovery({ task, navigate }: Navigation & { task: AgentTask }) {
  const { view } = useLiveCollaboration();
  // Check edits intentionally omit their command. Use the exact parent check to scope the receipt.
  const parent = task.checkEdit && view?.tasks.find(item => item.id === task.checkEdit?.checkId && item.sessionId === task.sessionId);
  const worldId = task.wikiEdit?.worldId ?? task.command?.worldId ?? task.conversation?.worldId ?? parent?.worldAgent?.request.worldId;
  if (!task.receipt || !worldId) return null;
  const origin = task.title + ' · 修订 ' + task.receipt.revision;
  const props = { worldId, navigate, origin };
  return <div className="recovery-actions">
    <RecoveryButton {...props} label="撤回任务" scope={{ kind: 'task', id: task.id }} />
    <RecoveryButton {...props} label="撤回本次操作" scope={{ kind: 'operation', id: task.receipt.operationId }} />
    <RecoveryButton {...props} label="撤回部分修改" scope={{ kind: 'task', id: task.id }} partial />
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
  const [request] = useState<RecoveryRequest>(() => ({ worldId, scope, operationId: crypto.randomUUID() }));
  const [catalog, setCatalog] = useState<RecoveryResult>();
  const [selected, setSelected] = useState<string[] | undefined>(partial ? [] : undefined);
  const [error, setError] = useState('');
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
    setError('');
    setPreview(undefined);
    try {
      const result = await api.recover(input);
      if (!input.selection) setCatalog(result);
      if (!choosing) setPreview({ request: input, result });
      body.current?.scrollTo(0, 0);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void read(request, partial); }, [request, partial]);

  async function submit() {
    if (!preview?.result.token || sending.current) return;
    sending.current = true;
    setSubmitting(true);
    setError('');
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
        setError(errorText(cause));
      } else {
        setUncertain(true);
        setError('暂时无法确定恢复结果。请核对原操作，或到修改历史查看。');
      }
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  }

  function choose() {
    setSelected(selected ?? []);
    setPreview(undefined);
    setError('');
    body.current?.scrollTo(0, 0);
  }
  const report = preview?.result ?? catalog;
  return <>
    <DialogHeader>
      <DialogTitle>{label}</DialogTitle>
      <DialogDescription>{origin}。{scope.kind === 'session' ? '只处理此会话在当前世界中的写入。' : ''}
        确认后会新增一条历史，保留原对话和修改记录。</DialogDescription>
    </DialogHeader>
    {receipt ? <div role="status">已恢复，保存为修订 {receipt.revision}。</div> :
      <div className="recovery-scroll" ref={body} tabIndex={0}>
        {busy && <p role="status">正在核对影响范围…</p>}
        {!busy && report && <>
          <p>{previewing ? '请核对恢复前后的内容' : '勾选要撤回的修改，再预览所选范围'} · 当前修订 {report.revision}</p>
          {report.warnings.map(message => <p className="recovery-warning" key={message}>{message}</p>)}
          {report.blockers.map(message => <p className="recovery-blocker" key={message}>{message}</p>)}
          {!report.items.length && !report.blockers.length && <p>没有需要恢复的修改。</p>}
          {report.items.map(item => {
            const key = itemKey(item);
            return <div className="recovery-item" key={key}>
              <label>
                {!previewing && <input type="checkbox" checked={keys.has(key)} disabled={item.state !== 'ready'}
                  onChange={event => setSelected(event.target.checked ? [...keys, key] : [...keys].filter(k => k !== key))} />}
                {item.label} · {states[item.state]}
              </label>
              <dl><dt>当前</dt><dd>{item.before}</dd><dt>恢复后</dt><dd>{item.after}</dd></dl>
            </div>;
          })}
        </>}
      </div>}
    {error && <p role="alert">{error}</p>}
    <div className="recovery-actions">
      <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={close}>{receipt || uncertain ? '关闭' : '取消'}</Button>
      {receipt ? <Button size="sm" asChild><a href={pathFor(worldId, 'history', 'changes', receipt.revision)} onClick={event => {
        const path = event.currentTarget.hash;
        close();
        if (navigate) { event.preventDefault(); navigate(path); }
      }}>查看新历史</a></Button> : !busy && <>
        {!uncertain && previewing && !!catalog?.items.length &&
          <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={choose}>重新选择范围</Button>}
        {!previewing && (!catalog
          ? <Button type="button" size="sm" onClick={() => void read(request, partial)}>重新预览</Button>
          : <Button type="button" size="sm" disabled={!selection?.length}
              onClick={() => void read({ ...request, selection })}>预览所选修改（{keys.size}）</Button>)}
        {preview?.result.token && <Button type="button" size="sm" disabled={submitting} onClick={() => void submit()}>
          {submitting ? '正在核对…' : uncertain ? '核对并重试原操作' : '确认恢复'}
        </Button>}
      </>}
    </div>
  </>;
}
