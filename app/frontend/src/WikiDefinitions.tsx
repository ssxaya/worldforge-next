import { forwardRef, useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Plus, SlidersHorizontal } from 'lucide-react';
import { marks, type DefinitionInput, type WorkspaceCommand, type WorkspaceState } from '../../contracts/workspace.ts';
import { command } from '../../client/wiki.ts';
import { Button } from './components/ui/button.tsx';
import { Input } from './components/ui/input.tsx';
import { Label } from './components/ui/label.tsx';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from './components/ui/select.tsx';
import { Textarea } from './components/ui/textarea.tsx';
import { useDirtyGuard, type DirtyHandle } from './hooks/useDirtyGuard.ts';
import { fieldTypeLabels } from './wiki-field-labels.ts';
import { errorText, UncertainWorkspaceSave } from './workspace-data.ts';

const markLabels: Partial<Record<(typeof marks)[number], string>> = {
  title: '标题', body: '正文', classification: '分类', navigation: '目录位置',
  source: '关系起点', target: '关系终点', 'time-start': '开始时间', 'time-end': '结束时间',
  'time-point': '时间点', summary: '摘要', cover: '封面', 'world-status': '世界创建进度',
  'navigation-folder': '目录文件夹', 'relation-definition': '关系定义',
  'relation-fields': '关系字段', 'relation-type': '关系类型',
};
type Props = { state: WorkspaceState; worldId: string; execute(command: WorkspaceCommand): Promise<WorkspaceState> };

export const WikiDefinitions = forwardRef<DirtyHandle, Props>(function WikiDefinitions({ state, worldId, execute }, ref) {
  const blank = (): DefinitionInput => ({ id: crypto.randomUUID(), scope: worldId, name: '', type: 'text', marks: [], constraints: {} });
  const [draft, setDraft] = useState(blank);
  const [base, setBase] = useState(state.revision);
  const [constraints, setConstraints] = useState('{}');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<WorkspaceCommand>();
  const selectorId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const atomic = useRef<DirtyHandle>(null);
  const signature = JSON.stringify({ draft, constraints });
  const [saved, setSaved] = useState(signature);
  const dirty = signature !== saved;

  useEffect(() => { if (!dirty) setBase(state.revision); }, [state.revision]);
  useDirtyGuard(ref, () => dirty || busy || Boolean(pending || atomic.current?.dirty()));

  function choose(definition: DefinitionInput) {
    if (busy || pending) return false;
    if (dirty && !window.confirm('字段定义有未保存修改，确定放弃并切换吗？')) return false;
    const next = JSON.stringify(definition.constraints, null, 2);
    setDraft(definition);
    setConstraints(next);
    setSaved(JSON.stringify({ draft: definition, constraints: next }));
    setBase(state.revision);
    setError('');
    setNotice('');
    return true;
  }

  async function save() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = { ...draft, constraints: JSON.parse(constraints) };
      const result = await execute(pending ?? { ...command(state, worldId, [{ type: 'definition.put', definition: next }]), baseRevision: base });
      setPending(undefined);
      setBase(result.revision);
      setSaved(signature);
      setNotice('字段定义已保存');
    } catch (cause) {
      setPending(cause instanceof UncertainWorkspaceSave ? cause.command : undefined);
      setError(errorText(cause));
    } finally { setBusy(false); }
  }

  const definitions = state.definitions.filter(definition =>
    (definition.scope === worldId || definition.scope === 'global') && !definition.id.startsWith('local.'));
  const selected = definitions.find(definition => definition.id === draft.id);
  const groups = [
    { name: '当前世界', items: definitions.filter(definition => !definition.system && definition.scope === worldId) },
    { name: '全局', items: definitions.filter(definition => !definition.system && definition.scope === 'global') },
    { name: '系统维护', items: definitions.filter(definition => definition.system) },
  ];
  return <section className="wiki-definition-panel">
    <p className="reading-description">新字段默认用于当前世界。全局定义的变更会影响所有共用它的世界。</p>
    <div className="wiki-action-row">
      <div className="wiki-control"><Label htmlFor={selectorId}>已有字段</Label>
        <Select value={selected?.id ?? ''} disabled={busy || Boolean(pending)} onValueChange={id => {
          const choice = definitions.find(definition => definition.id === id);
          if (!choice) return;
          const { version: _version, ...definition } = choice;
          choose(definition);
        }}>
          <SelectTrigger id={selectorId}><SelectValue placeholder="选择已有字段" /></SelectTrigger>
          <SelectContent>
            {groups.filter(group => group.items.length).map(group => <SelectGroup key={group.name}>
              <SelectLabel>{group.name}</SelectLabel>
              {group.items.map(definition => <SelectItem key={definition.id} value={definition.id}>{definition.name} · {fieldTypeLabels[definition.type]}</SelectItem>)}
            </SelectGroup>)}
          </SelectContent>
        </Select>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={busy || Boolean(pending)} onClick={() => {
        if (choose(blank())) nameInput.current?.focus();
      }}><Plus />新建字段定义</Button>
    </div>
    <form className="wiki-form-card" onSubmit={event => { event.preventDefault(); void save(); }}>
      <h2>{selected ? '编辑字段定义' : '新字段定义'}</h2>
      <fieldset className="wiki-definition-fields" disabled={busy || Boolean(pending)}>
        <label className="wiki-control">字段名称<Input ref={nameInput} aria-label="字段定义名称" value={draft.name} required onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
        <div className="wiki-form-grid">
          <label className="wiki-control">值类型<select aria-label="字段定义类型" value={draft.type} disabled={Boolean(draft.system)} onChange={e => setDraft({ ...draft, type: e.target.value as DefinitionInput['type'] })}>
            {Object.entries(fieldTypeLabels).map(([type, label]) => <option key={type} value={type}>{label}</option>)}</select></label>
          <label className="wiki-control">归属<select aria-label="字段定义归属" value={draft.scope} disabled={Boolean(selected)} onChange={e => setDraft({ ...draft, scope: e.target.value })}><option value={worldId}>当前世界</option><option value="global">所有世界共用</option></select></label>
        </div>
        <label className="wiki-control">用途说明<Textarea aria-label="字段用途说明" value={draft.comment ?? ''} onChange={e => setDraft({ ...draft, comment: e.target.value })} /></label>
        <details className="wiki-disclosure">
          <summary><SlidersHorizontal aria-hidden />功能标记与约束<ChevronRight aria-hidden /></summary>
          <div className="wiki-disclosure-body">
            <fieldset disabled={Boolean(draft.system)}><legend>功能标记</legend>
              <div className="wiki-marks">{Object.entries(markLabels).map(([key, label]) => {
                const mark = key as (typeof marks)[number];
                return <label key={mark}><input type="checkbox" checked={draft.marks.includes(mark)} onChange={e => setDraft({
                  ...draft, marks: e.target.checked ? [...draft.marks, mark] : draft.marks.filter(item => item !== mark),
                })} />{label}</label>;
              })}</div>
            </fieldset>
            <label className="wiki-control">约束（JSON）<Textarea className="font-mono" aria-label="字段约束" disabled={Boolean(draft.system)} value={constraints} onChange={e => setConstraints(e.target.value)} /></label>
            <p className="wiki-note">空对象表示没有额外限制。若需同时转换现有值，请使用「整体修改」。</p>
          </div>
        </details>
      </fieldset>
      {error && <p role="alert" className="inline-error">未保存：{error}</p>}{notice && <p role="status">{notice}</p>}
      <div className="wiki-actions"><Button type="submit" size="sm" disabled={busy || !draft.name.trim()}>{pending ? '核对并重试原保存' : '保存字段定义'}</Button></div>
    </form>
    <AtomicEdit ref={atomic} state={state} worldId={worldId} execute={execute} />
  </section>;
});

const AtomicEdit = forwardRef<DirtyHandle, Props>(function AtomicEdit({ state, worldId, execute }, ref) {
  const [changes, setChanges] = useState('[]');
  const [base, setBase] = useState(state.revision);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(changes);
  const [pending, setPending] = useState<WorkspaceCommand>();
  useDirtyGuard(ref, () => changes !== saved || busy || Boolean(pending));
  async function apply() {
    setBusy(true);
    setError('');
    try {
      const next = await execute(pending ?? { ...command(state, worldId, JSON.parse(changes)), baseRevision: base });
      setPending(undefined);
      setBase(next.revision);
      setSaved(changes);
    } catch (cause) {
      setPending(cause instanceof UncertainWorkspaceSave ? cause.command : undefined);
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  return <details className="wiki-disclosure">
    <summary><SlidersHorizontal aria-hidden />整体修改<ChevronRight aria-hidden /></summary>
    <div className="wiki-disclosure-body">
      <label className="wiki-control">提交内容（changes 数组）<Textarea disabled={busy || Boolean(pending)} className="font-mono" aria-label="整体修改内容" value={changes} onChange={e => setChanges(e.target.value)} /></label>
      <p className="wiki-note">字段定义和关联值将一并校验。准备版本 {base}</p>
      {error && <p role="alert" className="inline-error">{error}</p>}
      <div className="wiki-actions">
        <Button size="sm" variant="outline" disabled={busy || Boolean(pending)} onClick={() => { setBase(state.revision); setError(''); }}>采用当前版本 {state.revision}</Button>
        <Button size="sm" disabled={busy} onClick={() => void apply()}>{pending ? '核对并重试原保存' : '应用整体修改'}</Button>
      </div>
    </div>
  </details>;
});
