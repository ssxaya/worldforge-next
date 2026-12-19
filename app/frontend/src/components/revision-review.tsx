import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { reviseText, selectedChanges, type Decision, type WikiChange } from '../../../contracts/wiki-revision.ts';
import { WikiMarkdown } from '../WikiMarkdown.tsx';
import { emptyState } from '../workspace-data.ts';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog.tsx';
import { Textarea } from './ui/textarea.tsx';
import '../styles/revision-review.css';

const basis = { user: '用户指定', source: '原文依据', inference: '推断 · 待核实', creation: '新创作' };
const modes = ['原文','修订','采纳后'] as const;
type Props = {
  title: string; version: number; text: string; changes: WikiChange[]; close(): void;
  evidence?(item: WikiChange): ReactNode; apply?(ids: string[]): Promise<void>;
  rework?(draft: string): void; reselect?(): void;
};
export function RevisionReview({ title, version, text, changes, close, apply, evidence, rework, reselect }: Props) {
  const [mode, setMode] = useState<typeof modes[number]>('修订');
  const [index, setIndex] = useState(0);
  const [choices, setChoices] = useState<Record<string, Decision>>({});
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  const [unmapped, setUnmapped] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const paper = useRef<HTMLDivElement>(null);
  const item = changes[index]!;
  const selected = useMemo(() => selectedChanges(changes, choices), [choices, changes]);
  const rejected = changes.filter(c => choices[c.id] === 'reject').length;
  const dirty = Boolean(selected.length || rejected || comment);
  const preview = useMemo(() => {
    try {
      reviseText(text, changes);
      return { text: reviseText(text, selected) };
    } catch (e) { return { error: (e as Error).message }; }
  }, [text, changes, selected]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useLayoutEffect(() => {
    if (mode !== '修订' || preview.error || !paper.current) return;
    const marks = paper.current.querySelectorAll('.revision-mark');
    if (marks.length !== changes.length) setUnmapped(true);
  }, [mode, changes, preview.error]);
  const leave = () => { if (!busy && (!dirty || window.confirm('退出审阅并丢弃本轮选择和意见？'))) close(); };
  const jump = (i: number) => {
    setIndex(i); setMode('修订');
    requestAnimationFrame(() => {
      const mark = paper.current?.querySelectorAll<HTMLButtonElement>('.revision-mark')[i];
      mark?.focus({ preventScroll: true });
      mark?.scrollIntoView({ block: 'center' });
    });
  };
  useEffect(() => { if (mode === '修订') paper.current?.querySelector('[data-current="true"]')?.scrollIntoView({block:'center'}); }, [mode]);
  const decide = (value?: Decision) => {
    const next = { ...choices };
    if (value) next[item.id] = value; else delete next[item.id];
    setChoices(next);
  };
  function decorate(offset: number, value: string) {
    let last = 0;
    const parts: ReactNode[] = [];
    changes.forEach((change, i) => {
      const start = change.start - offset, end = change.end - offset;
      if (start < 0 || end > value.length) return;
      parts.push(<Fragment key={change.id}>{value.slice(last, start)}<button type="button" className="revision-mark"
        aria-label={'第 ' + (i+1) + ' 处修订'} data-current={i === index} onFocus={() => setIndex(i)} onClick={() => setIndex(i)}>
        {change.original && <del>{change.original}</del>}{change.replacement && <ins>{change.replacement}</ins>}
        <small>{i+1} · {choices[change.id] === 'accept' ? '已接受' : choices[change.id] === 'reject' ? '已拒绝' : '待定'}</small>
      </button></Fragment>);
      last = end;
    });
    return parts.length ? <>{parts}{value.slice(last)}</> : value;
  }
  async function submit() {
    if (!apply || lock.current || !selected.length || preview.error || unmapped) return;
    const scope = selected.map(c => (c.original || '插入') + ' → ' + (c.replacement || '删除')).join('\n');
    if (!window.confirm('只采纳以下 ' + selected.length + ' 处正文修订？其余修改需基于新版本重新提议。\n' + scope)) return;
    lock.current = true; setBusy(true); setError('');
    try { await apply(selected.map(c => c.id)); close(); }
    catch (e) { setError((e as Error).message); }
    finally { lock.current = false; setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open) leave(); }}>
    <DialogContent className={text.length < 320 ? 'revision-review revision-short' : 'revision-review'} showCloseButton={false} aria-describedby={undefined}>
      <header><DialogTitle>{title} <span>正文 · v{version}</span></DialogTitle>
        <Button aria-label="关闭审阅" variant="ghost" size="icon-sm" onClick={leave}><X /></Button></header>
      <div className="revision-toolbar" inert={busy}>
        {modes.map(label => <Button key={label} size="sm" variant={mode === label ? 'secondary' : 'ghost'}
          aria-pressed={mode === label} onClick={() => setMode(label)}>{label}</Button>)}
      </div>
      {preview.error || !item || unmapped ? <div role="alert">{preview.error || '原文无法可靠标记，请重新选取普通文字。'}
        {dirty && <Button onClick={() => setChoices({})}>清除选择</Button>}
        {reselect && <Button onClick={reselect}>重新选段</Button>}</div> :
      <div className="revision-layout" inert={busy}>
        <div className="revision-paper rich-text" ref={paper}>
          <WikiMarkdown text={mode === '采纳后' ? preview.text! : text} readOnly unstyled state={emptyState} onOpen={() => {}}
            decorate={mode === '修订' ? decorate : undefined} />
        </div>
        <aside aria-label="修订说明">
          <div className="revision-row"><strong>第 {index+1} / {changes.length} 处</strong>
            <Button aria-label="上一处" size="icon-sm" variant="ghost" disabled={!index} onClick={() => jump(index-1)}><ChevronLeft /></Button>
            <Button aria-label="下一处" size="icon-sm" variant="ghost" disabled={index === changes.length-1} onClick={() => jump(index+1)}><ChevronRight /></Button>
          </div>
          <p className="revision-meta">{basis[item.basis]} · {item.original ? '字符 ' + (item.start+1) + '–' + item.end : '在第 ' + item.start + ' 字后插入'}</p>
          <p>{item.reason}</p>
          {evidence?.(item)}
          <div className="revision-row">
            <Button size="sm" aria-pressed={choices[item.id] === 'accept'} onClick={() => decide('accept')}>接受</Button>
            <Button size="sm" variant="outline" aria-pressed={choices[item.id] === 'reject'} onClick={() => decide('reject')}>拒绝</Button>
            <Button size="sm" variant="ghost" disabled={!choices[item.id]} onClick={() => decide()}>取消决定</Button>
          </div>
          <div className="revision-row">{(['accept','reject'] as const).map(value => <Button key={value} size="sm" variant="ghost"
            onClick={() => setChoices(Object.fromEntries(changes.map(c => [c.id, value])))}>{value === 'accept' ? '全部接受' : '全部拒绝'}</Button>)}</div>
          {rework && <details><summary>要求返工</summary>
            <Textarea aria-label="返工意见" value={comment} onChange={event => setComment(event.target.value)}/>
            <Button size="sm" variant="outline" disabled={!comment.trim()} onClick={() => {
              const rows = selected.length ? selected : [item];
              try { rework(['请重新提议《' + title + '》正文 v' + version, ...rows.map(c => '第 ' + (c.start+1) + ' 字，原文「' + c.original + '」，建议「' + c.replacement + '」'), comment].join('\n')); close(); }
              catch (e) { setError((e as Error).message); }
            }}>将{selected.length ? '已接受项' : '当前项'}和意见放入草稿</Button>
          </details>}
        </aside>
      </div>}
      <footer><span role="status">接受 {selected.length} · 拒绝 {rejected} · 待定 {changes.length-selected.length-rejected}</span>
        {error && <p role="alert">{error}</p>}
        <Button disabled={!apply || !selected.length || busy || !!preview.error || unmapped} onClick={() => void submit()}>确认采纳 {selected.length} 处</Button></footer>
    </DialogContent>
  </Dialog>;
}
