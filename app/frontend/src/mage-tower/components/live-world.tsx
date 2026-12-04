import { forwardRef, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Castle, ChevronRight, Pencil, Plus } from 'lucide-react';
import { editWorld, encodeBytes, newWorld, titleOf } from '../../../../client/wiki.ts';
import { ApiClientError } from '../../../../client/index.ts';
import type { EntryDetail, WorldList, WorldSummary } from '../../../../contracts/workspace-read.ts';
import type { WorkspaceCommand } from '../../../../contracts/workspace.ts';
import type { Quote } from '../hooks/use-creation-chat.ts';
import { api } from '../../api.ts';
import { useDirtyGuard, type DirtyHandle } from '../../hooks/useDirtyGuard.ts';
import { emptyState, entryNotes, errorText, readEntryNotes, saveWorkspace, UncertainWorkspaceSave, useWorkspaceRead, workspaceState } from '../workspace-data.ts';
import { pathFor, type View } from '../world.ts';
import { Button } from './ui/button.tsx';
import { Card, CardContent } from './ui/card.tsx';
import { Input } from './ui/input.tsx';
import { Textarea } from './ui/textarea.tsx';
import { HomeDashboard, ResourceRow, WorkspacePage } from './workspace-pages.tsx';

export function ReadStatus({ error, loading, retry }: { error?: string; loading: boolean; retry(): void }) {
  if (error) return <div className="live-notice" role="alert"><p>读取失败。{error}</p><Button variant="outline" onClick={retry}>重新读取</Button></div>;
  return loading ? <p role="status">正在读取…</p> : null;
}

export function WorldLanding({ worlds, loading, error, retry, expired }: { worlds: WorldSummary[]; loading: boolean; error?: string; retry(): void; expired?: boolean }) {
  return <section className="reading-page">
    <header className="reading-header"><h1>我的世界</h1></header>
    {expired && <p role="status">这个链接来自独立法师塔 Demo，请在原 Demo 中打开。</p>}
    <ReadStatus loading={loading} error={error} retry={retry} />
    {!loading && !error && worlds.length === 0 && <p className="reading-description">这里还没有世界。从一个名字或一段想法开始。</p>}
    {worlds.length > 0 && <Card className="workspace-section" size="sm"><CardContent className="asset-list">
      {worlds.map(world => <Button variant="ghost" asChild key={world.id} className="asset-row">
        <a href={pathFor(world.id, 'home')}><Castle /><span className="min-w-0 flex-1 truncate" title={world.name}>{world.name}</span>
          <small className="asset-folder">{world.status === 'draft' ? '草案' : '已创建'}</small><ChevronRight /></a>
      </Button>)}
    </CardContent></Card>}
    <div className="settings-actions"><Button asChild size="sm" variant="outline"><a href={pathFor('', 'create')}><Plus />创建世界</a></Button></div>
  </section>;
}

export function WorldOverview({ world, overview, active, revision, recent, taskCount, task, taskStatus }: {
  world: WorldSummary; overview: boolean; active: boolean; revision: number; recent: View[];
  taskCount?: number; task?: { id: string; title: string; status: string }; taskStatus: ReactNode;
}) {
  const root = useWorkspaceRead(world.id, async () => entryNotes(await api.entry(world.id, world.id)), active, revision);
  const directory = useWorkspaceRead(overview ? '' : world.id, () => api.directory(world.id), active, revision);
  const files = useWorkspaceRead(overview ? '' : world.id, () => api.files(world.id), active, revision);
  const history = useWorkspaceRead(overview ? '' : world.id, () => api.history(world.id, world.id), active, revision);
  const blueprint = <div className="dashboard-actions"><ReadStatus {...root} />
    <Button asChild variant="outline" size="sm"><a href={pathFor(world.id, 'create')}><Pencil />{world.status === 'draft' ? '继续世界草案' : '编辑世界蓝图'}</a></Button>
  </div>;
  if (overview) return <WorkspacePage title={world.name} description={root.data}>
    <Card size="sm" className="workspace-section"><CardContent className="asset-list">
      <ResourceRow href={pathFor(world.id, 'wiki', 'index')} title="Wiki" />
      <ResourceRow href={pathFor(world.id, 'wiki', 'timeline')} title="时间线" description="待接入" />
      <ResourceRow href={pathFor(world.id, 'space')} title="空间" file />
    </CardContent></Card>
    {blueprint}
  </WorkspacePage>;
  const entries = directory.data?.entries.filter(entry => entry.kind !== 'world');
  const latest = [...recent].reverse().filter(tab => tab.world === world.id);
  const article = latest.filter(tab => tab.area === 'wiki').map(tab => entries?.find(entry => entry.id === tab.item)).find(Boolean) ?? entries?.find(entry => !entry.folder);
  const file = latest.filter(tab => tab.area === 'space').map(tab => files.data?.files.find(file => file.id === tab.item)).find(Boolean) ?? files.data?.files[0];
  return <HomeDashboard world={world} notes={root.data}
    counts={{ entries: entries?.length, files: files.data?.files.length, tasks: taskCount, blueprintEdits: history.data?.history.length }}
    reading={[
      ...(article ? [{ href: pathFor(world.id, 'wiki', article.id), title: article.title, description: 'Wiki' }] : []),
      ...(file ? [{ href: pathFor(world.id, 'space', file.id), title: file.path.split('/').at(-1) ?? file.path, description: '资料', file: true }] : []),
    ]}
    readingStatus={<>
      <ReadStatus {...directory} />
      <ReadStatus {...files} />
    </>}
    readingLoaded={Boolean(directory.data && files.data && !directory.error && !files.error)}
    task={task && { ...task, href: pathFor(world.id, 'tasks', task.id) }}
    taskStatus={taskStatus}
    blueprint={<>{blueprint}{history.error && <ReadStatus {...history} />}</>}
  />;
}

type WorldFormProps = {
  world?: WorldSummary;
  list?: WorldList;
  active: boolean;
  revision: number;
  refresh(list: WorldList): void;
  navigate(path: string): void;
  begin(quote?: Quote): void;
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

const WorldFormFields = forwardRef<DirtyHandle, WorldFormProps & { initial?: Blueprint }>(function WorldFormFields({ world, list, refresh, navigate, begin, initial }, ref) {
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
  const [pending, setPending] = useState<{ command: WorkspaceCommand; worldId: string; intent: 'save' | 'confirm' | 'chat'; quote?: Quote }>();
  const hasInput = name !== saved.name || notes !== saved.notes || !!file;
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
    if (saving.current) return;
    if (world && intent === 'chat' && !hasInput && !pending) { begin(); return; }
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
      else if (!world) navigate(pathFor(action.worldId, 'create'));
      if (action.intent === 'chat') begin(action.quote);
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
  return <section className="reading-page live-panel"><header className="reading-header"><h1>{world?.status === 'created' ? '世界蓝图' : '创作草案'}</h1></header>
    <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void submit('save'); }}>
      <label htmlFor={fieldId + '-name'}>世界名称</label>
      <Input id={fieldId + '-name'} value={name} disabled={busy || Boolean(pending)} onChange={event => setName(event.target.value)} />
      <label htmlFor={fieldId + '-notes'}>灵感描述</label>
      <Textarea id={fieldId + '-notes'} value={notes} className="min-h-36" disabled={busy || Boolean(pending)} readOnly={saved.notesUnavailable} onChange={event => setNotes(event.target.value)} />
      {saved.notesUnavailable && <p className="wiki-note">灵感描述保留为原件。此处仍可编辑名称和创建进度。</p>}
      <label htmlFor={fieldId + '-source'}>添加 TXT 或 Markdown 旧稿</label>
      <Input ref={fileInput} id={fieldId + '-source'} type="file" accept=".txt,.md,.markdown" disabled={busy || Boolean(pending)} onChange={event => setFile(event.target.files?.[0])} />
      <div className="live-actions">
        {pending && !busy ? <Button type="button" onClick={() => void submit(pending.intent)}>核对并重试原保存</Button> : <>
          {world?.status !== 'created' && <Button type="button" disabled={busy || conflict} onClick={() => void submit('confirm')}>{world ? '确认创建世界' : '创建世界'}</Button>}
          <Button type="submit" variant="outline" disabled={busy || conflict}>{world?.status === 'created' ? '保存蓝图' : '保存草案'}</Button>
          <Button type="button" variant="secondary" disabled={busy || conflict} onClick={() => void submit('chat')}>开始共创</Button>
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
