import { RevisionEvidence } from './revision-evidence.tsx';
import { useContext, useRef, useState } from 'react';
import type { AgentTask } from '../../../contracts/collaboration.ts';
import type { WikiRevision, WorldEvidence } from '../../../contracts/world-agent.ts';
import { bodyRefs, resourceText } from '../../../client/wiki.ts';
import { api } from '../api.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { errorText, emptyState } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { RevisionContext } from './revision-context.ts';
import { RevisionReview } from './revision-review.tsx';
import { WikiDelivery, wikiAttempt } from './wiki-delivery.tsx';
import { Button } from './ui/button.tsx';

export function RevisionResult({ task, worldId, proposal, evidence, navigate }: {
  task: AgentTask; worldId: string; proposal: WikiRevision; evidence: WorldEvidence[]; navigate(path: string): void;
}) {
  const context = useContext(RevisionContext);
  const { view, act } = useLiveCollaboration();
  const { attempt, editable } = wikiAttempt(task, view);
  const [source, setSource] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<{id: string; selectedIds: string[]} | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const {targetId,resourceId,version,title,changes} = proposal;
  if (!context || worldId !== proposal.worldId) return null;
  const entry = pathFor(worldId,'wiki',targetId);
  const dirty = () => {
    if (context.dirty(targetId)) throw new Error('此条目有未保存的手稿。请先保存，或保留手稿并返回编辑。');
  };
  async function open() {
    setLoading(true); setError('');
    try {
      dirty();
      const detail = await api.entry(worldId,targetId,true);
      const refs = bodyRefs(detail,detail.object);
      if (detail.revision !== proposal.revision || refs.length !== 1 || refs[0]?.resource !== resourceId || refs[0]?.version !== version)
        throw new Error('资料已变化，请打开条目重新选段并提议。');
      const saved = await api.resourceVersion(worldId,resourceId,version);
      dirty();
      setSource(resourceText({...emptyState,resourceVersions:[saved]},resourceId,version));
    } catch (e) { setError(errorText(e)); }
    finally { setLoading(false); }
  }
  async function apply(ids: string[]) {
    dirty();
    const selectedIds = [...ids].sort();
    if (pending.current) {
      const previous = pending.current;
      const known = (await api.collaboration()).tasks.find(t => t.id === previous.id);
      if (known) {
        if (known.wikiEdit?.proposalId !== task.id || JSON.stringify(known.wikiEdit.selectedIds) !== JSON.stringify(selectedIds))
          throw new Error('原任务已登记，请先核对原选择。');
        pending.current = undefined;
        return;
      }
      if (JSON.stringify(previous.selectedIds) !== JSON.stringify(selectedIds))
        throw new Error('上次提交结果未确定，请先用原选择重试。');
    }
    pending.current ??= { id: crypto.randomUUID(), selectedIds };
    try {
      await act({ type:'task.wiki-revise', proposalId:task.id, ...pending.current });
    } catch (e) {
      const original = pending.current;
      const known = await api.collaboration().then(v => v.tasks.find(t => t.id === original.id), () => undefined);
      if (!known || known.wikiEdit?.proposalId !== task.id || JSON.stringify(known.wikiEdit.selectedIds) !== JSON.stringify(selectedIds)) throw e;
    }
    pending.current = undefined;
  }
  const close = () => { setSource(undefined); requestAnimationFrame(() => trigger.current?.focus()); };
  const cited = new Set(changes.filter(c => attempt?.wikiEdit?.selectedIds?.includes(c.id)).flatMap(c => c.evidence));
  const reference = (e: WorldEvidence, i: number) => <RevisionEvidence key={i} source={e} />;
  return <section className="assistant-task-state wiki-proposal" aria-label="正文修订建议">
    <strong>{title} · 正文 v{version} · {changes.length} 处修订</strong>
    <details><summary>查看原提案</summary>{changes.map(c => <p key={c.id}>第 {c.start+1} 字 · {c.original || '插入'} → {c.replacement || '删除'} · {c.reason}</p>)}</details>
    <WikiDelivery task={task} attempt={attempt} worldId={worldId} navigate={navigate} />
    {attempt?.receipt && <p>已采纳 {attempt.wikiEdit?.selectedIds?.length} 处。{attempt.wikiEdit?.selectedIds?.length !== changes.length && '其余修改需基于新版本重新提议。'}</p>}
    {editable && <Button ref={trigger} size="sm" variant="outline" disabled={loading} onClick={() => void open()}>在正文审阅</Button>}
    <a className="source-link" href={entry} onClick={event => { event.preventDefault(); navigate(entry); }}>{attempt?.receipt ? '打开已保存的条目' : '打开条目'}</a>
    {attempt?.receipt && cited.size > 0 && <details><summary>采纳依据</summary>{evidence.map((e,i) => cited.has(i) && reference(e,i))}</details>}
    <details><summary>{attempt?.receipt ? '仅查阅' : '本轮查阅'}</summary>{evidence.map((e,i) => (!attempt?.receipt || !cited.has(i)) && reference(e,i))}</details>
    {error && <p role="alert">{error}</p>}
    {source !== undefined && <RevisionReview key={task.id} text={source} title={title} version={version} changes={changes}
      close={close} apply={editable ? apply : undefined} rework={context.rework} reselect={() => { close(); navigate(entry); }}
      evidence={change => <>{change.evidence.map(i => evidence[i] && reference(evidence[i]!,i))}
        <p className="revision-meta">只修改正文，相关字段保持原样。</p></>} />}
  </section>;
}
