import { forwardRef, useRef, useState } from 'react';
import { BookOpenText, History } from 'lucide-react';
import { newObject, relocate, resourceText, titleOf, valuesFor } from '../../../../client/wiki.ts';
import type { DirectoryEntry, EntryHistoryRecord, HistoricalEntry } from '../../../../contracts/workspace-read.ts';
import type { ContentObject, WorkspaceCommand } from '../../../../contracts/workspace.ts';
import { api } from '../../api.ts';
import { useDirtyGuard, type DirtyHandle } from '../../hooks/useDirtyGuard.ts';
import { WikiDefinitions } from '../../WikiDefinitions.tsx';
import { WikiEntry } from '../../WikiEntry.tsx';
import { WikiPreviewContext, WikiPreviewLoader } from '../../WikiMarkdown.tsx';
import { emptyState, entryNotes, entryVersion, errorText, saveWorkspace, UncertainWorkspaceSave, useWorkspaceRead, workspaceState } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { ResourceRow, WorkspacePage } from './workspace-pages.tsx';
import { ReadStatus } from './live-world.tsx';
import { ArticleHeader, RelatedEntries } from './article-view.tsx';
import { Button } from './ui/button.tsx';
import { Card, CardContent } from './ui/card.tsx';

type WikiProps = {
  worldId: string;
  entries: DirectoryEntry[];
  revision: number;
  active: boolean;
  changed(): void;
  navigate(path: string, replace?: boolean): void;
};

export const LiveWikiIndex = forwardRef<DirtyHandle, WikiProps>(function LiveWikiIndex(props, ref) {
  const { worldId, entries, revision, active, changed, navigate } = props;
  const root = useWorkspaceRead(worldId, () => api.entry(worldId, worldId), active, revision);
  const [name, setName] = useState('');
  const [folder, setFolder] = useState(false);
  const [location, setLocation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<{ id: string; command: WorkspaceCommand }>();
  useDirtyGuard(ref, () => busy || Boolean(pending) || !!name);
  async function create() {
    if (!root.data || busy) return;
    setBusy(true); setError('');
    try {
      const state = workspaceState(root.data, entries);
      const work = pending ?? newObject(state, worldId, name, 'entry', [], [], folder, location || undefined);
      setPending(work);
      await saveWorkspace(work.command, () => api.entry(worldId, work.id));
      setPending(undefined); setName(''); changed(); navigate(pathFor(worldId, 'wiki', work.id));
    } catch (cause) {
      if (!(cause instanceof UncertainWorkspaceSave)) setPending(undefined);
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  const visible = entries.filter(entry => entry.kind !== 'world');
  const names = new Map(visible.map(entry => [entry.id, entry.title]));
  return <WorkspacePage title="Wiki" className="live-panel">
    {visible.length ? <Card size="sm" className="workspace-section"><CardContent className="asset-list">
      {visible.map(entry => <ResourceRow key={entry.id} href={pathFor(worldId, 'wiki', entry.id)} title={entry.title}
        description={entry.locations.map(id => names.get(id)).filter(Boolean).join('、') || undefined} />)}
    </CardContent></Card> : <p className="panel-empty">这个世界还没有 Wiki 条目。</p>}
    <div className="dashboard-actions"><Button size="sm" asChild variant="outline"><a href={pathFor(worldId, 'wiki', 'definitions')}>字段定义</a></Button></div>
    <form className="live-box" onSubmit={event => { event.preventDefault(); void create(); }}>
      <label>条目名称<input value={name} required disabled={busy || Boolean(pending)} onChange={event => setName(event.target.value)} /></label>
      <label>条目类型<select value={folder ? 'folder' : 'entry'} disabled={busy || Boolean(pending)} onChange={event => setFolder(event.target.value === 'folder')}><option value="entry">普通条目</option><option value="folder">文件夹</option></select></label>
      <label>初始位置<select value={location} disabled={busy || Boolean(pending)} onChange={event => setLocation(event.target.value)}><option value="">待整理</option>{entries.filter(entry => entry.folder).map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label>
      <Button disabled={!root.data || busy || !name.trim()}>{pending ? '核对并重试原保存' : folder ? '创建文件夹' : '创建条目'}</Button>
      <ReadStatus {...root} />
      {error && <p role="alert">未保存。{error}</p>}
    </form>
  </WorkspacePage>;
});

export const LiveEntry = forwardRef<DirtyHandle, WikiProps & { id: string; toolbar: HTMLElement | null; pin(entry: DirectoryEntry): void }>(function LiveEntry({ worldId, id, revision, entries, active, changed, navigate, toolbar, pin }, ref) {
  const item = useWorkspaceRead(worldId + ':' + id, () => api.entry(worldId, id), active, revision);
  const [destination, setDestination] = useState('');
  const [source, setSource] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<WorkspaceCommand>();
  const editor = useRef<DirtyHandle>(null);
  useDirtyGuard(ref, () => busy || Boolean(pending) || Boolean(editor.current?.dirty()));
  if (!item.data) return <section className="reading-page"><ReadStatus {...item} /></section>;
  const detail = item.data;
  const state = workspaceState(detail, entries);
  const summaries = [...entries, ...detail.linked];
  const summary = summaries.find(entry => entry.id === id);
  const open = (target: string, newTab?: boolean) => {
    const owner = summaries.find(entry => entry.id === target)?.worldId ?? worldId;
    navigate(pathFor(owner, 'wiki', target), !newTab);
  };
  const execute = (command: WorkspaceCommand) => saveWorkspace(command, async () => {
    const next = await api.entry(worldId, id);
    changed(); item.retry();
    return workspaceState(next, entries);
  });
  async function updatePosition(remove: boolean) {
    if (editor.current?.dirty()) { setError('请先保存或取消当前条目修改。'); return; }
    setError(''); setNotice(''); setBusy(true);
    try {
      const command = pending ?? relocate(state, detail.object, remove ? '' : destination, remove ? source : undefined, !remove);
      await execute(command);
      setPending(undefined); setNotice(remove ? '已移除此位置，条目仍保留。' : '已添加位置，条目身份保持不变。');
    } catch (cause) {
      setPending(cause instanceof UncertainWorkspaceSave ? cause.command : undefined);
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  const locations = summary?.locations.map(parent => entries.find(entry => entry.id === parent)?.title).filter(Boolean) ?? [];
  const classification = valuesFor(state, detail.object, 'classification').find(value => typeof value === 'string');
  const relatedLinks = <div className="entry-links">{detail.linked.map(link => <Button asChild variant="outline" size="sm" key={link.id}>
    <a href={pathFor(link.worldId, 'wiki', link.id)}><BookOpenText />{link.title}</a>
  </Button>)}</div>;
  const details = <>
    <details className="entry-directory-details"><summary>目录位置</summary>
      <label>添加到<select value={destination} onChange={event => setDestination(event.target.value)} disabled={busy || Boolean(pending)}>
        <option value="">选择文件夹</option>{entries.filter(entry => entry.folder && entry.id !== id).map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
      </select></label>
      <Button size="sm" variant="outline" disabled={busy || (!destination && !pending)} onClick={() => void updatePosition(false)}>{pending ? '核对并重试原保存' : '添加位置'}</Button>
      <label>已有位置<select value={source} onChange={event => setSource(event.target.value)} disabled={busy || Boolean(pending)}>
        <option value="">选择要移除的位置</option>{summary?.locations.map(parent => <option key={parent} value={parent}>{entries.find(entry => entry.id === parent)?.title ?? parent}</option>)}
      </select></label>
      <Button size="sm" variant="outline" disabled={busy || !source || Boolean(pending)} onClick={() => void updatePosition(true)}>移除此位置</Button>
      {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    </details>
    <Button asChild variant="outline" size="sm"><a href={pathFor(worldId, 'history', id)}><History />查看修改历史</a></Button>
  </>;
  return <section className="reading-page entry-page wiki-workbench">
    <ArticleHeader section={locations[0] ?? 'Wiki'} title={summary?.title ?? titleOf(state, detail.object)}
      kind={summary?.folder ? '文件夹' : classification} location={locations.slice(1).join('、') || undefined} />
    <ReadStatus {...item} />
    <WikiPreviewContext.Provider value={target => { const entry = summaries.find(entry => entry.id === target); if (entry) pin(entry); }}>
      <WikiPreviewLoader.Provider value={target => entryNotesFromSummary(summaries, worldId, target)}>
        <WikiEntry ref={editor} object={detail.object} state={state} execute={execute} onOpen={open} loadVersion={entryVersion} loadVersions={api.versions}
          workbench={{ toolbar, active, blocked: busy || Boolean(pending), details, relations: detail.linked.length ? relatedLinks : <p className="reading-description">暂无结构化关系。</p>,
            related: detail.linked.length > 0 && <RelatedEntries>{relatedLinks}</RelatedEntries> }} />
      </WikiPreviewLoader.Provider>
    </WikiPreviewContext.Provider>
  </section>;
});

async function entryNotesFromSummary(entries: DirectoryEntry[], worldId: string, id: string) {
  return entryNotes(await api.entry(entries.find(entry => entry.id === id)?.worldId ?? worldId, id));
}

export const LiveDefinitions = forwardRef<DirtyHandle, WikiProps>(function LiveDefinitions({ worldId, entries, active, revision, changed }, ref) {
  const root = useWorkspaceRead(worldId, () => api.entry(worldId, worldId), active, revision);
  return <section className="reading-page live-panel wiki-workbench"><ReadStatus {...root} />{root.data && <WikiDefinitions ref={ref} state={workspaceState(root.data, entries)} worldId={worldId} execute={command => saveWorkspace(command, async () => {
    const next = await api.entry(worldId, worldId);
    changed(); root.retry();
    return workspaceState(next, entries);
  })} />}</section>;
});

export function LiveHistory({ worldId, id, entries, active, revision }: Pick<WikiProps, 'worldId' | 'entries' | 'active' | 'revision'> & { id?: string }) {
  const history = useWorkspaceRead(id ? worldId + ':' + id : '', () => api.history(worldId, id!), active, revision);
  return <section className="reading-page live-panel"><header className="reading-header"><h1>修改历史</h1></header>
    {id ? <><ReadStatus {...history} />
      {history.data?.history.length === 0 && <p>暂无修改记录。</p>}
      {history.data?.history.map(record => <HistoryRow key={record.operationId} record={record} />)}
    </> : <div className="live-links">{entries.map(entry => <a key={entry.id} href={pathFor(worldId, 'history', entry.id)}>{entry.title}</a>)}</div>}
  </section>;
}

function HistoryRow({ record }: { record: EntryHistoryRecord }) {
  const [open, setOpen] = useState(false);
  return <details className="live-box" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>版本 {record.revision} · {new Date(record.createdAt).toLocaleString()}</summary>
    {open && record.changes.map(change => <div key={change.id}>
      <h3>修改前</h3><HistoryVersion object={change.before as ContentObject | null} snapshot={record.snapshots.before} />
      <h3>修改后</h3><HistoryVersion object={change.after as ContentObject | null} snapshot={record.snapshots.after} />
    </div>)}
  </details>;
}

function HistoryVersion({ object, snapshot }: { object: ContentObject | null; snapshot: HistoricalEntry | null }) {
  return object && snapshot ? <>
    <p>{snapshot.title}</p>
    {snapshot.bodies.map((body, index) => <HistoryBody key={index} body={body} />)}
    <pre>{JSON.stringify(Object.fromEntries(Object.entries(object.fields).filter(([field]) => !field.startsWith('sys.'))), null, 2)}</pre>
  </> : <p>此版本没有条目。</p>;
}

function HistoryBody({ body }: { body: HistoricalEntry['bodies'][number] }) {
  const notes = useWorkspaceRead(body.worldId + ':' + body.resourceId + ':' + body.version, async () => {
    const version = await api.resourceVersion(body.worldId, body.resourceId, body.version);
    try { return { text: resourceText({ ...emptyState, resourceVersions: [version] }, body.resourceId, body.version) }; }
    catch { return { text: undefined }; }
  });
  return <div><small>{body.label}</small><ReadStatus {...notes} />
    {notes.data && (notes.data.text === undefined ? <p>这份历史正文无法解码为文字。</p> : <pre>{notes.data.text}</pre>)}
  </div>;
}
