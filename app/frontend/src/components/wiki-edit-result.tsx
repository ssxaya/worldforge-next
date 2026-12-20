import { useContext, useRef, useState } from 'react';
import { ApiClientError } from '../../../client/index.ts';
import type { AgentTask } from '../../../contracts/collaboration.ts';
import type { WikiEditProposal } from '../../../contracts/world-agent.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { errorText } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { RevisionContext } from './revision-context.ts';
import { WikiDelivery, wikiAttempt } from './wiki-delivery.tsx';
import { Button } from './ui/button.tsx';

export function WikiEditResult({ proposal, task, worldId, navigate }: {
  proposal: WikiEditProposal; task: AgentTask; worldId: string; navigate(path: string): void;
}) {
  const context = useContext(RevisionContext);
  const { view, act } = useLiveCollaboration();
  const { attempt, editable } = wikiAttempt(task,view);
  const [chosen, setChosen] = useState(() => proposal.items.map(item => item.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<{ id: string; selectedItems: string[] } | undefined>(undefined);
  const sending = useRef(false);
  const selected = editable ? chosen : attempt?.wikiEdit?.selectedItems;
  const all = chosen.length === proposal.items.length;
  const file=proposal.input.action==='space';
  const removed = proposal.input.action==='space' && proposal.input.op==='delete' || proposal.input.action==='identity' && ['delete','unlink'].includes(proposal.input.op);
  const target = attempt?.receipt && removed ? undefined : attempt?.receipt ? attempt.wikiEdit?.entryId : proposal.input.targetId;
  const dirty = () => proposal.input.action==='batch' ?
    task.worldAgent?.executor==='agents-sdk-v1' && task.worldAgent.reply?.wikiReads?.some(t=>t.kind==='object'&&context?.dirty(t.id))
    : target && context?.dirty(target);

  function rework() {
    setError('');
    try {
      const labels = proposal.items.filter(item => chosen.includes(item.id)).map(item => item.label);
      const identity = target ? '，编号 ' + target : '';
      context?.rework('请重新核对《' + proposal.title + '》' + identity + '，仅为以下项目重新提议，其他内容保持原样。\n' +
        labels.join('、') + '\n返工意见：', 'entry');
    } catch (e) { setError(errorText(e)); }
  }

  async function apply() {
    if (sending.current || !chosen.length) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      if (dirty()) throw new Error('此条目有未保存的手稿，请先返回编辑。');
      // Reuse the operation identifier after a lost response, including its exact selection.
      if (pending.current?.id === attempt?.id && attempt?.status === 'cancelled') pending.current = undefined;
      const previous = pending.current;
      if (previous && (previous.selectedItems.length !== chosen.length || previous.selectedItems.some(id => !chosen.includes(id)))) {
        throw new Error('上次提交结果未确定，请先按原选择重试。');
      }
      pending.current ??= { id:crypto.randomUUID(), selectedItems:[...chosen].sort() };
      await act({ type:'task.wiki-apply', proposalId:task.id, id:pending.current.id,
        ...(all ? {} : {selectedItems:pending.current.selectedItems}) });
      pending.current = undefined;
    } catch (e) {
      if (e instanceof ApiClientError && e.status >= 400 && e.status < 500) pending.current = undefined;
      setError(errorText(e));
    }
    finally { sending.current = false; setBusy(false); }
  }

  return <section className="assistant-task-state wiki-proposal" aria-label="组合修改建议">
    <strong>{proposal.title} · {proposal.items.length} 项修改</strong>
    <p>{{ user:'作者指定', source:'依据原文', creation:'新增创作', inference:'推断，待核实' }[proposal.basis]} · {proposal.reason}</p>
    {editable && <Button variant="ghost" size="sm" disabled={busy}
      onClick={() => setChosen(all ? [] : proposal.items.map(item => item.id))}>{all ? '取消全选' : '全选'}</Button>}
    {!!proposal.notes?.length && <details><summary>{proposal.notes.length} 项保留原样</summary>
      <ul>{proposal.notes.map((note,i)=><li key={i}>{note}</li>)}</ul></details>}
    <ul className="wiki-edit-list">{proposal.items.map(item => <li key={item.id}>
      {editable ? <label><input type="checkbox" disabled={busy} checked={chosen.includes(item.id)}
        onChange={e => setChosen(e.target.checked ? [...chosen,item.id] : chosen.filter(id => id !== item.id))} />
        {item.label}</label> : <strong>{item.label}{selected && !selected.includes(item.id) && ' · 未采纳'}</strong>}
      <p><del>{item.before || '未填写'}</del> → <ins>{item.after || '移除'}</ins></p>
    </li>)}</ul>
    <WikiDelivery task={task} attempt={attempt} worldId={worldId} navigate={navigate} />
    {editable && <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={busy || !chosen.length} onClick={() => void apply()}>采纳 {chosen.length} 项</Button>
      {context && <Button size="sm" variant="outline" disabled={busy || !chosen.length} onClick={rework}>返工所选</Button>}
    </div>}
    {target && <a className="source-link" href={pathFor(worldId,file?'space':'wiki',target)} onClick={e => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault(); navigate(e.currentTarget.hash);
    }}>{file ? '打开空间文件' : attempt?.receipt ? '打开已保存的条目' : '打开原条目'}</a>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
