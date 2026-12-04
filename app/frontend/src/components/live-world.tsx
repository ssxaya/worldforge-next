import { forwardRef, useEffect, useId, useRef, useState } from 'react';
import { editWorld, encodeBytes, newWorld, titleOf } from '../../../client/wiki.ts';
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
import { fileLabel, ReadStatus } from './live-workspace.tsx';
import { Page, ResourceRow } from './workspace-pages.tsx';

type WorldFormProps = {
  world?: WorldSummary;
  list?: WorldList;
  active: boolean;
  revision: number;
  refresh(list: WorldList): void;
  navigate(path: string): void;
  begin?(quote?: ResourceQuote): void;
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

const WorldFormFields = forwardRef<DirtyHandle, WorldFormProps & { initial?: Blueprint }>(function WorldFormFields({ world, list, refresh, navigate, begin, section, archived, initial }, ref) {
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
  const [file, setFile] = useState<File>();
  const fileInput = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const [pending, setPending] = useState<{ command: WorkspaceCommand; worldId: string; intent: 'save' | 'confirm' | 'chat'; quote?: ResourceQuote }>();
  const hasInput = name !== saved.name || notes !== saved.notes || !!file;
  const sources = useWorkspaceRead(section === 'notes' ? world?.id ?? '' : '', () => api.files(world!.id), !archived);
  useDirtyGuard(ref, () => busy || Boolean(pending) || hasInput);
  const remoteRevision = initial?.detail?.revision ?? -1;
  const savedRevision = saved.detail?.revision ?? -1;
  useEffect(() => {
    if (!initial || busy || pending || hasInput || remoteRevision <= savedRevision) return;
    setSaved(initial);
    setName(initial.name);
    setNotes(initial.notes);
  }, [initial, busy, pending, hasInput, remoteRevision, savedRevision]);

  async function submit(intent: 'save' | 'confirm' | 'chat') {
    if (archived || saving.current) return;
    if (world && intent === 'chat' && !hasInput && !pending) { begin?.(); return; }
    saving.current = true;
    const heldNotes = Boolean(saved.notesUnavailable && notes !== saved.notes);
    setBusy(true); setError(''); setNotice(''); setConflict(false);
    try {
      let prepared = pending;
      if (!prepared) {
        const confirm = intent === 'confirm';
        if (file && (!/\.(txt|md|markdown)$/i.test(file.name) || file.size > 1_000_000)) throw new Error('请选择不超过 1 MB 的 TXT 或 Markdown。');
        const source = file ? { name: file.name, mime: /\.(md|markdown)$/i.test(file.name) ? 'text/markdown' : 'text/plain', content: encodeBytes(new Uint8Array(await file.arrayBuffer())) } : undefined;
        if (saved.detail && world) {
          const state = workspaceState(saved.detail);
          prepared = { command: editWorld(state, saved.detail.object, name.trim(), notes, name !== saved.name, !saved.notesUnavailable && notes !== saved.notes, confirm), worldId: world.id, intent };
          if (source) {
            const id = crypto.randomUUID();
            prepared.command.changes.push({ type: 'resource.put', id, worldId: world.id, path: `资料/${id.slice(0, 8)}/${source.name}`, mime: source.mime, content: source.content, space: true });
          }
        } else {
          const revision = list?.revision ?? (await api.worlds()).revision;
          prepared = { ...newWorld({ ...emptyState, revision }, name, notes, source, confirm ? 'created' : 'draft'), intent };
        }
        if (source) {
          const attachment = prepared.command.changes.find(change => change.type === 'resource.put' && change.space !== false);
          if (attachment?.type === 'resource.put') prepared.quote = { worldId: prepared.worldId, resourceId: attachment.id, path: attachment.path, version: 1, text: '' };
        }
      }
      setPending(prepared);
      const action = prepared;
      const result = await saveWorkspace(action.command, async receipt => {
        const [worlds, latest] = await Promise.all([api.worlds(), readBlueprint(action.worldId)]);
        return { worlds, latest, newer: latest.detail.revision > receipt.revision };
      });
      setPending(undefined);
      setFile(undefined);
      if (fileInput.current) fileInput.current.value = '';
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
      else if (action.intent === 'save' && world?.status !== 'created') navigate(pathFor('', 'home', 'drafts'));
      else if (!world) navigate(pathFor(action.worldId, 'create'));
      if (action.intent === 'chat') begin?.(action.quote);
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
  return <section className="reading-page form-page">
    <header className="reading-header"><h1>{world?.status === 'created' ? '世界蓝图' : '创作草案'}</h1></header>
    <form className="grid gap-4" inert={archived} onSubmit={event => { event.preventDefault(); void submit('save'); }}>
      <label htmlFor={fieldId + '-name'}>世界名称</label>
      <Input id={fieldId + '-name'} value={name} disabled={busy || Boolean(pending)} onChange={event => setName(event.target.value)} />
      <label htmlFor={fieldId + '-notes'}>灵感描述</label>
      <Textarea id={fieldId + '-notes'} value={notes} className="min-h-36" disabled={busy || Boolean(pending)} readOnly={saved.notesUnavailable} onChange={event => setNotes(event.target.value)} />
      {saved.notesUnavailable && <p className="wiki-note">灵感描述保留为原件。此处仍可编辑名称和创建进度。</p>}
      <label htmlFor={fieldId + '-source'}>添加 TXT 或 Markdown 旧稿</label>
      <Input ref={fileInput} id={fieldId + '-source'} type="file" accept=".txt,.md,.markdown" disabled={busy || Boolean(pending)} onChange={event => setFile(event.target.files?.[0])} />
      <div className="live-actions">
        {pending && !busy ? <Button type="button" onClick={() => void submit(pending.intent)}>核对并重试原保存</Button> : <>
          {world?.status !== 'created' && <Button type="button" disabled={busy || conflict} onClick={() => void submit('confirm')}>确认创建</Button>}
          <Button type="submit" variant="outline" disabled={busy || conflict}>{world?.status === 'created' ? '保存蓝图' : '保存草案'}</Button>
          {begin && <Button type="button" variant="secondary" disabled={busy || conflict} onClick={() => void submit('chat')}>开始共创</Button>}
          {world && <Button asChild variant="ghost"><a href={pathFor(world.id, 'wiki', 'index')}>详细编辑条目与关系</a></Button>}
        </>}
      </div>
    </form>
    {error && <p role="alert">未保存。{error}</p>}
    {!conflict && hasInput && remoteRevision > savedRevision && <p role="status">服务器已有更新。你的输入仍在，保存时会核对版本。</p>}
    {conflict && <Button variant="outline" disabled={busy} onClick={() => void readLatest()}>读取最新版本，保留我的输入</Button>}
    {notice && <p role="status">{notice}</p>}
    {notice.startsWith('已读取新版本') && <details className="live-box"><summary>查看服务器版本</summary><p>{saved.name}</p><p className="live-notes">{saved.notes}</p></details>}
  </section>;
});
