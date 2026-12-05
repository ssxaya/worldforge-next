import { forwardRef, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { BookOpen, Paperclip, Plus, Sparkles, X } from 'lucide-react';
import { addDraftEntries, editWorld, encodeBytes, newWorld, titleOf } from '../../../client/wiki.ts';
import { ApiClientError } from '../../../client/index.ts';
import type { EntryDetail, WorldList, WorldSummary } from '../../../contracts/workspace-read.ts';
import type { WorkspaceCommand } from '../../../contracts/workspace.ts';
import type { ResourceQuote } from './live-space.tsx';
import { api } from '../api.ts';
import { useDirtyGuard, type DirtyHandle } from '../hooks/useDirtyGuard.ts';
import { emptyState, entryNotes, errorText, readEntryNotes, saveWorkspace, UncertainWorkspaceSave, useWorkspaceRead, workspaceState } from '../workspace-data.ts';
import { pathFor, type View } from '../world.ts';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';
import { Textarea } from './ui/textarea.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { fileLabel, ReadStatus } from './live-workspace.tsx';
import { Page, ResourceRow } from './workspace-pages.tsx';
import { IdeationStart, type IdeationMode } from './ideation-start.tsx';
import { BlueprintTaskProgress } from './live-collaboration.tsx';

type WorldFormProps = {
  world?: WorldSummary;
  list?: WorldList;
  active: boolean;
  revision: number;
  refresh(list: WorldList): void;
  navigate(path: string): void;
  begin?(id: string, name: string, quotes: ResourceQuote[], modelRevision: number, mode: IdeationMode): void;
  ready?: boolean;
  selectedQuotes?: ResourceQuote[];
  openAssistant?(): void;
  structure?: ReactNode;
  section: string;
  archived?: boolean;
};
type Blueprint = { detail?: EntryDetail; name: string; notes: string; notesUnavailable?: boolean };

async function readBlueprint(worldId: string) {
  const detail = await api.entry(worldId, worldId);
  return { detail, name: titleOf(workspaceState(detail), detail.object), ...await readEntryNotes(detail) };
}

export const WorldForm = forwardRef<DirtyHandle, WorldFormProps>(function WorldForm(props, ref) {
  const { world, active, revision } = props;
  const root = useWorkspaceRead(world?.id ?? '', () => readBlueprint(world!.id), active, revision);
  if (world && !root.data) return <section className="reading-page"><ReadStatus {...root} /></section>;
  return <WorldFormFields ref={ref} {...props} initial={root.data} />;
});

const WorldFormFields = forwardRef<DirtyHandle, WorldFormProps & { initial?: Blueprint }>(function WorldFormFields({ world, list, refresh, navigate, begin, ready, selectedQuotes = [], openAssistant, structure, section, archived, initial, active, revision }, ref) {
  const blank: Blueprint = { name: '', notes: '' };
  const baseline = initial ?? blank;
  const fieldId = useId();
  const [name, setName] = useState(baseline.name);
  const [notes, setNotes] = useState(baseline.notes);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(baseline);
  const [files, setFiles] = useState<File[]>([]);
  const [draftEntries, setDraftEntries] = useState<{ id: string; title: string }[]>([]);
  const [entryTitle, setEntryTitle] = useState('');
  const [launchStep, setLaunchStep] = useState<'materials' | 'confirm'>();
  const startButton = useRef<HTMLButtonElement>(null);
  const launchStepRef = useRef(launchStep);
  const changeLaunchStep = (step?: typeof launchStep) => {
    launchStepRef.current = step;
    setLaunchStep(step);
  };
  const restoreLaunchFocus = () => { if (!launchStepRef.current) startButton.current?.focus(); };
  const saving = useRef(false);
  type Launch = { quotes: ResourceQuote[]; modelRevision: number; mode: IdeationMode };
  const [pending, setPending] = useState<{ command: WorkspaceCommand; worldId: string; intent: 'save' | 'confirm' | 'chat'; launch?: Launch }>();
  const hasInput = name !== saved.name || notes !== saved.notes || files.length > 0 || draftEntries.length > 0 || Boolean(entryTitle.trim());
  const sources = useWorkspaceRead(world?.id ?? '', () => api.files(world!.id), active && !archived, revision);
  const model = useWorkspaceRead(launchStep ? 'model-settings' : '', api.modelSettings, active, revision);
  const savedMaterials = sources.data?.files.filter(item => /^资料\/(?:构思\/[a-f0-9]{8}\/|[a-f0-9]{8}\/)?[^/]+\.(txt|md|markdown)$/i.test(item.path)) ?? [];
  const referenced = [...selectedQuotes, ...savedMaterials.filter(file => !selectedQuotes.some(quote => quote.resourceId === file.id)).map(file => ({
    worldId: file.worldId, resourceId: file.id, version: file.version, path: file.path, text: '',
  }))];
  useDirtyGuard(ref, () => busy || Boolean(pending) || hasInput);
  const remoteRevision = initial?.detail?.revision ?? -1;
  const savedRevision = saved.detail?.revision ?? -1;
  useEffect(() => {
    if (!initial || busy || pending || hasInput || remoteRevision <= savedRevision) return;
    setSaved(initial);
    setName(initial.name);
    setNotes(initial.notes);
  }, [initial, busy, pending, hasInput, remoteRevision, savedRevision]);

  async function submit(intent: 'save' | 'confirm' | 'chat', launch?: Launch) {
    if (archived || saving.current) return;
    if (intent === 'chat' && !pending && !launch) return;
    if (world && launch && !hasInput && !pending) {
      begin?.(world.id, world.name, launch.quotes, launch.modelRevision, launch.mode);
      return;
    }
    saving.current = true;
    const heldNotes = Boolean(saved.notesUnavailable && notes !== saved.notes);
    setBusy(true); setError(''); setNotice(''); setConflict(false);
    try {
      let prepared = pending;
      if (!prepared) {
        const confirm = intent === 'confirm';
        if (files.some(file => !/\.(txt|md|markdown)$/i.test(file.name) || file.size > 1_000_000)) throw new Error('请选择每份不超过 1 MB 的 TXT 或 Markdown。');
        if (files.reduce((size, file) => size + file.size, 0) > 1_400_000) throw new Error('单次保存的文件合计不能超过 1.4 MB，请分次保存。');
        const state = saved.detail && world ? workspaceState(saved.detail) : { ...emptyState, revision: list?.revision ?? (await api.worlds()).revision };
        if (saved.detail && world) {
          prepared = { command: editWorld(state, saved.detail.object, name.trim(), notes, name !== saved.name, !saved.notesUnavailable && notes !== saved.notes, confirm), worldId: world.id, intent };
        } else {
          prepared = { ...newWorld(state, name, notes, undefined, confirm ? 'created' : 'draft'), intent };
        }
        addDraftEntries(state, prepared.command, prepared.worldId, [...draftEntries.map(item => item.title), entryTitle.trim()].filter(Boolean));
        const id = prepared.worldId;
        const added: ResourceQuote[] = [];
        for (const file of files) {
          const resourceId = crypto.randomUUID();
          const path = `资料/构思/${resourceId.slice(0, 8)}/${file.name}`;
          const mime = /\.(md|markdown)$/i.test(file.name) ? 'text/markdown' : 'text/plain';
          prepared.command.changes.push({ type: 'resource.put', id: resourceId, worldId: id, path, mime, content: encodeBytes(new Uint8Array(await file.arrayBuffer())), space: true });
          added.push({ worldId: id, resourceId, path, version: 1, text: '' });
        }
        if (launch) prepared.launch = { ...launch, quotes: [...launch.quotes, ...added] };
      }
      setPending(prepared);
      const action = prepared;
      const result = await saveWorkspace(action.command, async receipt => {
        const [worlds, latest] = await Promise.all([api.worlds(), readBlueprint(action.worldId)]);
        return { worlds, latest, newer: latest.detail.revision > receipt.revision };
      });
      setPending(undefined);
      setFiles([]);
      setDraftEntries([]);
      setEntryTitle('');
      refresh(result.worlds);
      if (world) {
        setSaved(result.latest);
        setName(result.latest.name);
        if (!heldNotes) setNotes(result.latest.notes);
      } else {
        setSaved(blank);
        setName(''); setNotes('');
      }
      const newerContent = world && result.newer && (result.latest.name !== name.trim() || result.latest.notes !== notes);
      setNotice(heldNotes ? '保存完成。尚未提交的灵感描述仍保留。' : newerContent ? '保存完成。服务器已有更新，表单已显示最新内容。' : action.intent === 'confirm' || world?.status === 'created' ? '世界已保存' : '世界草案已保存');
      if (action.intent === 'confirm' && !heldNotes) navigate(pathFor(action.worldId, 'wiki', 'index'));
      else if (action.intent === 'save' && !world) navigate(pathFor('', 'home', 'drafts'));
      else if (!world) navigate(pathFor(action.worldId, 'create'));
      if (action.launch) begin?.(action.worldId, result.latest.name || '未命名世界', action.launch.quotes, action.launch.modelRevision, action.launch.mode);
    } catch (cause) {
      if (!(cause instanceof UncertainWorkspaceSave)) setPending(undefined);
      setConflict(cause instanceof ApiClientError && cause.code === 'VERSION_CONFLICT');
      setError(errorText(cause));
    } finally { saving.current = false; setBusy(false); }
  }
  async function readLatest() {
    setBusy(true);
    try {
      const nextList = await api.worlds();
      refresh(nextList);
      if (world) {
        const latest = await readBlueprint(world.id);
        if (name === saved.name) setName(latest.name);
        if (notes === saved.notes) setNotes(latest.notes);
        setSaved(latest);
        setNotice('已读取新版本。编辑过的输入仍保留，请与下面的内容核对后再保存。');
      } else setNotice('已读取最新世界列表。你的草案仍保留，可以重新保存。');
      setConflict(false); setError('');
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  if (section !== 'draft') return <Page title={section === 'notes' ? '资料' : '蓝图'}>
    <p className="whitespace-pre-wrap">{notes || '可以先在创作草案中写下灵感。'}</p>
    {section === 'notes' && <><ReadStatus {...sources} />
      {sources.data?.files.map(source => <ResourceRow key={source.id} href={pathFor(source.worldId, 'space', source.id)} title={fileLabel(source.path).title} file />)}
    </>}
    <Button asChild size="sm" variant="outline"><a href={pathFor(world?.id ?? '', 'create')}>返回草案</a></Button>
  </Page>;
  const locked = busy || Boolean(pending) || archived;
  const tooManyMaterials = referenced.length + files.length > 12;
  const canLaunch = Boolean(model.data?.configured && (!world || sources.data && !sources.error) && !tooManyMaterials);
  return <section className="reading-page draft-workspace">
    <header className="reading-header">
      <h1>{world?.status === 'created' ? '世界蓝图' : '世界草案'}</h1>
      <div className="draft-actions">
        {pending && !busy ? <Button type="button" onClick={() => void submit(pending.intent)}>核对并重试原保存</Button> : <>
          <Button type="submit" form={fieldId} variant="outline" disabled={busy || conflict || archived}>{world?.status === 'created' ? '保存蓝图' : '保存草案'}</Button>
          {begin && <Button ref={startButton} type="button" variant="outline" disabled={busy || conflict || !ready} onClick={() => changeLaunchStep('materials')}><Sparkles />构思</Button>}
          {world?.status !== 'created' && <Button type="button" disabled={busy || conflict || archived} onClick={() => void submit('confirm')}>确认创建</Button>}
        </>}
      </div>
    </header>
    <form id={fieldId} className="draft-world-name" onSubmit={event => { event.preventDefault(); void submit('save'); }}>
      <label htmlFor={fieldId + '-name'}>世界名称</label>
      <Input id={fieldId + '-name'} value={name} disabled={locked} onChange={event => setName(event.target.value)} placeholder="未命名世界" />
    </form>
    <section className="draft-structure" aria-label="世界结构">
      <div className="draft-structure-head"><BookOpen size={16} /><h2>世界结构</h2></div>
      <div className="draft-foundation">
        <label htmlFor={fieldId + '-notes'}>世界设定</label>
        <Textarea id={fieldId + '-notes'} value={notes} disabled={locked} readOnly={saved.notesUnavailable}
          onChange={event => setNotes(event.target.value)} placeholder="写下世界的背景、规则或正在发生的事…" />
        {saved.notesUnavailable && <p className="wiki-note">世界设定保存在原件中。</p>}
      </div>
      <div className="draft-entries">
        <h3>条目与关系</h3>
        {structure}
        {draftEntries.length > 0 && <ul aria-label="待保存的条目">{draftEntries.map(item => <li key={item.id}>
          <span>{item.title}</span>
          <Button size="icon-xs" type="button" variant="ghost" aria-label={`移除 ${item.title}`} disabled={locked}
            onClick={() => setDraftEntries(previous => previous.filter(row => row.id !== item.id))}><X /></Button>
        </li>)}</ul>}
        {!archived && <form className="draft-entry-input" onSubmit={event => {
          event.preventDefault();
          if (!entryTitle.trim() || locked) return;
          setDraftEntries(previous => [...previous, { id: crypto.randomUUID(), title: entryTitle.trim() }]);
          setEntryTitle('');
        }}>
          <Input aria-label="新条目名称" placeholder="输入人物、地点或设定名称…" value={entryTitle} maxLength={120} disabled={locked}
            onChange={event => setEntryTitle(event.target.value)} />
          <Button type="submit" variant="outline" size="sm" disabled={locked || !entryTitle.trim()}><Plus />添加条目</Button>
        </form>}
      </div>
    </section>
    {world && !archived && <BlueprintTaskProgress worldId={world.id} embedded onAdopt={openAssistant} />}
    <Dialog open={active && launchStep === 'materials'} onOpenChange={open => { if (!open) changeLaunchStep(); }}>
      <DialogContent className="ideation-prep" onCloseAutoFocus={event => { event.preventDefault(); restoreLaunchFocus(); }}>
        <DialogHeader><DialogTitle>构思材料</DialogTitle><DialogDescription>可以补充灵感，也可以带上旧稿一起构思。</DialogDescription></DialogHeader>
        <div className="draft-materials">
          <label htmlFor={fieldId + '-idea'}>灵感描述</label>
          <Textarea id={fieldId + '-idea'} value={notes} disabled={locked} readOnly={saved.notesUnavailable}
            onChange={event => setNotes(event.target.value)} />
          <Button variant="outline" size="sm" asChild>
            <label className="ideation-upload"><Paperclip />添加 TXT 或 Markdown 旧稿
              <Input className="sr-only" aria-label="添加 TXT 或 Markdown 旧稿" type="file" multiple accept=".txt,.md,.markdown" disabled={locked} onChange={event => {
                const added = [...(event.target.files ?? [])];
                setFiles(previous => [...previous, ...added]);
                event.target.value = '';
              }} />
            </label>
          </Button>
          {files.length > 0 && <ul aria-label="待保存的材料">{files.map((file, index) => <li key={index}>
            <span>{file.name}</span><Button size="icon-xs" variant="ghost" aria-label={`移除 ${file.name}`} disabled={locked}
              onClick={() => setFiles(previous => previous.filter((_, item) => item !== index))}><X /></Button>
          </li>)}</ul>}
          {referenced.length > 0 && <ul aria-label="已保存的材料">{referenced.map((file, index) => <li key={index}>{materialName(file.path)}</li>)}</ul>}
        </div>
        <ReadStatus {...model} /><ReadStatus {...sources} />
        {tooManyMaterials && <p role="alert">一次构思最多 12 份资料。可在空间选择文件或片段后分批送入。</p>}
        {model.data && !model.data.configured && <p className="reading-description">请先配置<Button variant="link" size="sm" asChild><a href={pathFor(world?.id ?? '', 'settings', 'model')}>模型连接</a></Button>。</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={() => changeLaunchStep()}>返回</Button>
          <Button variant="outline" disabled={locked || !hasInput} onClick={() => { changeLaunchStep(); void submit('save'); }}>仅保存草案</Button>
          <Button disabled={locked || !canLaunch} onClick={() => changeLaunchStep('confirm')}>继续构思</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <IdeationStart open={active && launchStep === 'confirm'} dismiss={() => changeLaunchStep()} restoreFocus={restoreLaunchFocus}
      ready={canLaunch}
      start={mode => {
        if (!model.data?.configured) return;
        changeLaunchStep();
        void submit('chat', { quotes: referenced, modelRevision: model.data.revision, mode });
      }} />
    {error && <p role="alert">未保存。{error}</p>}
    {!conflict && hasInput && remoteRevision > savedRevision && <p role="status">服务器已有更新。你的输入仍在，保存时会核对版本。</p>}
    {conflict && <Button variant="outline" disabled={busy} onClick={() => void readLatest()}>读取最新版本，保留我的输入</Button>}
    {notice && <p role="status">{notice}</p>}
    {notice.startsWith('已读取新版本') && <details className="live-box"><summary>查看服务器版本</summary><p>{saved.name}</p><p className="live-notes">{saved.notes}</p></details>}
  </section>;
});

function materialName(path: string) {
  return path.split('/').at(-1) ?? path;
}
