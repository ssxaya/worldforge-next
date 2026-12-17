import { useRef, useState } from 'react';
import { ApiClientError } from '../../../client/index.ts';
import { reworkSlots, type ReworkSlot } from '../../../client/rework.ts';
import type { AgentAction, AgentTask, ReworkCandidate, ReworkTarget } from '../../../contracts/collaboration.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { errorText } from '../workspace-data.ts';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog.tsx';
import { Textarea } from './ui/textarea.tsx';
import { SettingsSelect } from './settings-select.tsx';
import '../styles/rework.css';

type Action = Extract<AgentAction, { type: 'task.rework' }>;
const display = (slot: ReworkSlot) => slot.choices?.find(x => x.key === slot.value)?.title ?? slot.value;

function Slot({ item, target, toggle }: { item: ReworkSlot; target?: ReworkTarget; toggle(next?: ReworkTarget): void }) {
  const [selection, select] = useState<ReworkTarget>();
  return <div className="rework-slot">
    <label><input type="checkbox" checked={!!target} onChange={() => toggle(target ? undefined : { key: item.key })} /> {item.label}</label>
    {item.choices ? <p>{display(item)}</p> : <Textarea readOnly aria-label={item.label + '原文'} value={item.value}
      onSelect={event => {
        const { selectionStart: start, selectionEnd: end } = event.currentTarget;
        select(start < end ? { key: item.key, start, end } : undefined);
      }} />}
    {selection && <Button size="xs" variant="outline" onClick={() => toggle(selection)}>只返工选中文字</Button>}
    {target?.start !== undefined && <p>选中「{item.value.slice(target.start, target.end)}」
      <Button size="xs" variant="ghost" onClick={() => toggle({ key: item.key })}>改为整段</Button></p>}
    {target && !!item.related?.length && <small>改名将同步显示在关联关系中 · {item.related.join('、')}</small>}
    {target && item.choices && <small>可选端点 · {item.choices.map(c => c.title).join('、')}</small>}
    {target && item.basis?.excerpt && <small>原版依据 · {item.basis.excerpt}</small>}
  </div>;
}

function Compare({ versions, current }: { versions: { label: string; value: string; draft: ReworkCandidate }[]; current: string }) {
  const [other, setOther] = useState('');
  const active = versions.find(v => v.value === current)!;
  const previous = versions.find(v => v.value !== current && v.value === other) ?? versions.find(v => v.value !== current)!;
  const before = new Map(reworkSlots(previous.draft).map(slot => [slot.key, slot]));
  const differences = reworkSlots(active.draft).filter(slot => slot.value !== before.get(slot.key)?.value);
  return <section aria-label="返工差异">
    <SettingsSelect label="对照版本" value={previous.value} options={versions.filter(v => v.value !== current)} onChange={setOther} />
    {!differences.length && <p>两个版本的文字相同。</p>}
    {differences.map(slot => <article className="live-box" key={slot.key}>
      <strong>{slot.group} · {slot.label}</strong>
      <p>{previous.label} · {display(before.get(slot.key)!)}</p>
      <p>{active.label} · {display(slot)}</p>
      {before.get(slot.key)?.basis?.excerpt && <small>对照版依据 · {before.get(slot.key)?.basis?.excerpt}</small>}
    </article>)}
  </section>;
}

export function ReworkPanel({ task, batch, readOnly, renderEditor }: {
  task: AgentTask; batch?: number; readOnly?: boolean;
  renderEditor(candidate: ReworkCandidate, versionId?: string): React.ReactNode;
}) {
  const { act, view } = useLiveCollaboration();
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState('');
  const [targets, setTargets] = useState<ReworkTarget[]>([]);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<Action | undefined>(undefined);
  const attempts = view?.tasks.filter(t => t.rework?.proposalId === task.id && t.rework.batch === batch) ?? [];
  const versions = [{ label: '原稿', value: '', draft: task.conversation!.reply! as ReworkCandidate },
    ...attempts.flatMap((t, i) => t.status === 'completed' && t.reworkResult
      ? [{ label: '返工 ' + (i + 1), value: t.id, draft: t.reworkResult }] : [])];
  const selected = versions.find(v => v.value === version) ?? versions[0]!;
  const groups = new Map<string, ReworkSlot[]>();
  if (open) for (const slot of reworkSlots(selected.draft)) {
    if (!groups.has(slot.group)) groups.set(slot.group, []);
    groups.get(slot.group)!.push(slot);
  }
  const locked = busy || Boolean(pending.current);
  async function submit() {
    if (busy || readOnly) return;
    pending.current ??= { type: 'task.rework', id: crypto.randomUUID(), request: {
      proposalId: task.id, worldId: task.conversation!.worldId, batch, versionId: selected.value || undefined,
      targets, feedback: feedback.trim(),
    } };
    setBusy(true); setError('');
    try {
      await act(pending.current);
      pending.current = undefined;
      setFeedback(''); setTargets([]);
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.status < 500) pending.current = undefined;
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  if (readOnly && !attempts.length) return null;
  return <div className="live-actions">
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next); }}>
      <DialogTrigger asChild><Button variant="outline" size="sm">{readOnly ? '查看返工记录' : '局部返工与版本对照'}</Button></DialogTrigger>
      <DialogContent className="rework-dialog" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>局部返工{batch !== undefined && ' · 第 ' + (batch + 1) + ' 批'}</DialogTitle></DialogHeader>
        <div className="rework-body">
          {attempts.map((t, i) => <div className="live-box" key={t.id}>
            <strong>返工 {i + 1} · {versions.find(v => v.value === (t.rework?.versionId ?? ''))?.label}起稿</strong>
            <p>{t.rework!.feedback}</p><p>{t.error ?? t.step}</p>
            {!readOnly && !locked && (t.status === 'failed' || t.status === 'cancelled') && <Button size="xs" variant="outline" onClick={() => {
              setVersion(t.rework!.versionId ?? ''); setTargets(t.rework!.targets); setFeedback(t.rework!.feedback);
            }}>恢复本次选区和意见</Button>}
          </div>)}
          {versions.length > 1 && <>
            <SettingsSelect label="当前版本" options={versions} value={selected.value} disabled={locked}
              onChange={id => { setVersion(id); setTargets([]); }} />
            <Compare versions={versions} current={selected.value} />
          </>}
          {!readOnly && <fieldset disabled={locked}>
            <legend>从{selected.label}选择返工内容</legend>
            <p>勾选整项，或在原文中选中文字。仅提交所选内容、条目名称和相关依据。改写后请重新核实出处。</p>
            {[...groups].map(([group, items]) => <details key={group}>
              <summary>{group} · 已选 {targets.filter(target => items.some(item => item.key === target.key)).length}/{items.length}</summary>
              <Button size="xs" variant="outline" onClick={() => {
                const rest = targets.filter(target => !items.some(item => item.key === target.key));
                setTargets(targets.length - rest.length === items.length ? rest : [...rest, ...items.map(({ key }) => ({ key }))]);
              }}>全选或取消本项</Button>
              {items.map(item => <Slot key={selected.value + item.key} item={item} target={targets.find(t => t.key === item.key)}
                toggle={target => setTargets(values => [...values.filter(t => t.key !== item.key), ...target ? [target] : []])} />)}
            </details>)}
            <label>返工意见<Textarea placeholder="例如，沿用旧稿中的姓" value={feedback} maxLength={4000} onChange={e => setFeedback(e.target.value)} /></label>
          </fieldset>}
          {error && <p role="alert">{error}</p>}
          {targets.length > 1000 && <p role="alert">一次最多返工 1000 项，请缩小范围。</p>}
        </div>
        <div className="live-actions">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setOpen(false)}>{readOnly ? '关闭' : '选用' + selected.label + '并返回'}</Button>
          {!readOnly && <Button size="sm" disabled={busy || !targets.length || targets.length > 1000 || !feedback.trim()} onClick={() => void submit()}>
            {pending.current ? '核对并重试' : '提交返工（' + targets.length + '）'}
          </Button>}
        </div>
      </DialogContent>
    </Dialog>
    {!readOnly && versions.length > 1 && <span>当前 · {selected.label}</span>}
    {!readOnly && renderEditor(selected.draft, selected.value || undefined)}
  </div>;
}
