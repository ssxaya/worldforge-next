import {useLanguage} from '../language.tsx';
import { forwardRef, useId, useRef, useState } from 'react';
import { BookOpen, ChevronRight, Folder, History, Link2, Plus, SlidersHorizontal } from 'lucide-react';
import { newObject, relocate, resourceText, titleOf, valuesFor } from '../../../client/wiki.ts';
import type { DirectoryEntry, EntryHistoryRecord, HistoricalEntry } from '../../../contracts/workspace-read.ts';
import type { ContentObject, WorkspaceCommand } from '../../../contracts/workspace.ts';
import { api } from '../api.ts';
import { useDirtyGuard, type DirtyHandle } from '../hooks/useDirtyGuard.ts';
import { WikiDefinitions } from '../WikiDefinitions.tsx';
import { WikiEntry } from '../WikiEntry.tsx';
import { WikiPreviewContext, WikiPreviewLoader } from '../WikiMarkdown.tsx';
import { emptyState, entryNotes, entryVersion, errorText, saveWorkspace, UncertainWorkspaceSave, useWorkspaceRead, workspaceState } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { HistoryActions, WorldHistory, HistoryStatus } from './world-history.tsx';
import { Page, ResourceRow } from './workspace-pages.tsx';
import { LiveDirectory, ReadStatus } from './live-workspace.tsx';
import { Button } from './ui/button.tsx';
import { Card, CardContent } from './ui/card.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible.tsx';
import { Input } from './ui/input.tsx';

type WikiProps = {
  worldId: string;
  entries: DirectoryEntry[];
  revision: number;
  active: boolean;
  navigate(path: string, replace?: boolean): void;
};

export const LiveWikiIndex = forwardRef<DirtyHandle, WikiProps>(function LiveWikiIndex(props, ref) {
  const { worldId, entries, revision, active, navigate } = props;
  const root = useWorkspaceRead(worldId, () => api.entry(worldId, worldId,true), active, revision);
  const [name, setName] = useState('');
  const [folder, setFolder] = useState(false);
  const [location, setLocation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<{ id: string; command: WorkspaceCommand }>();
  const [creating, setCreating] = useState(false);
  const formId = useId();
  const createTrigger = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useDirtyGuard(ref, () => busy || Boolean(pending) || !!name);
  async function create() {
    if (!root.data || busy) return;
    setBusy(true); setError('');
    try {
      const state = workspaceState(root.data, entries);
      const work = pending ?? newObject(state, worldId, name, 'entry', [], [], folder, location || undefined);
      setPending(work);
      await saveWorkspace(work.command, () => api.entry(worldId, work.id,true));
      setPending(undefined); setName(''); setCreating(false); navigate(pathFor(worldId, 'wiki', work.id));
    } catch (cause) {
      if (!(cause instanceof UncertainWorkspaceSave)) setPending(undefined);
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  const visible = entries.filter(entry => entry.kind !== 'world');
  const names = new Map(visible.map(entry => [entry.id, entry.title]));
  const openCreate = () => {
    if (creating) nameInput.current?.focus();
    else setCreating(true);
  };
  const actions = <div className="wiki-actions">
    <Button size="sm" variant="outline" asChild><a href={pathFor(worldId, 'wiki', 'definitions')}><SlidersHorizontal />字段定义</a></Button>
    <Button ref={createTrigger} size="sm" onClick={openCreate} aria-expanded={creating} aria-controls={creating ? formId : undefined}><Plus />新建条目</Button>
  </div>;
  return <LiveDirectory world={worldId} type="wiki" actions={actions}
    empty={<div className="wiki-directory-empty"><BookOpen aria-hidden /><p>这个世界还没有 Wiki 条目。</p></div>}
    rows={visible.map(entry => ({
    id: entry.id, title: entry.title,
    group: entry.locations.map(id => names.get(id)).filter(Boolean).join('、') || 'Wiki',
  }))}>
    {!creating && <ReadStatus {...root} />}
    {creating && <form id={formId} className="wiki-form-card" onSubmit={event => { event.preventDefault(); void create(); }}>
      <label className="wiki-control">条目名称<Input autoFocus ref={nameInput} value={name} required disabled={busy || Boolean(pending)} onChange={event => setName(event.target.value)} /></label>
      <div className="wiki-form-grid">
        <label className="wiki-control">条目类型<select value={folder ? 'folder' : 'entry'} disabled={busy || Boolean(pending)} onChange={event => setFolder(event.target.value === 'folder')}><option value="entry">普通条目</option><option value="folder">文件夹</option></select></label>
        <label className="wiki-control">初始位置<select value={location} disabled={busy || Boolean(pending)} onChange={event => setLocation(event.target.value)}><option value="">待整理</option>{entries.filter(entry => entry.folder).map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label>
      </div>
      <ReadStatus {...root} />
      {error && <p role="alert">未保存。{error}</p>}
      <div className="wiki-actions">
        <Button type="button" size="sm" variant="ghost" disabled={busy || Boolean(pending)} onClick={() => {
          setCreating(false); setName(''); setFolder(false); setLocation(''); setError(''); createTrigger.current?.focus();
        }}>取消</Button>
        <Button size="sm" disabled={!root.data || busy || !name.trim()}>{pending ? '核对并重试原保存' : folder ? '创建文件夹' : '创建条目'}</Button>
      </div>
    </form>}
  </LiveDirectory>;
});

export const LiveEntry = forwardRef<DirtyHandle, WikiProps & { id: string; toolbar: HTMLElement | null; pin(entry: DirectoryEntry): void; quote?(item: import('../hooks/use-creation-chat.ts').Quote): void }>(function LiveEntry({ worldId, id, revision, entries, active, navigate, toolbar, pin, quote }, ref) {
  const {t}=useLanguage();
  // execute emits one WORKSPACE_CHANGED. Only that next refresh may consume
  // this save's read. Focus, another revision or a retry must load afresh.
  const readback = useRef<{ worldId: string; id: string; revision: number; result: ReturnType<typeof api.entry> } | undefined>(undefined);
  const item = useWorkspaceRead(worldId + ':' + id, () => {
    const pending = readback.current;
    readback.current = undefined;
    if (pending?.worldId === worldId && pending.id === id && pending.revision === revision) return pending.result;
    return api.entry(worldId, id,true);
  }, active, revision);
  const [destination, setDestination] = useState('');
  const [source, setSource] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<WorkspaceCommand>();
  const editor = useRef<DirtyHandle>(null);
  const relation = useRef<DirtyHandle>(null);
  useDirtyGuard(ref, () => busy || Boolean(pending) || Boolean(editor.current?.dirty() || relation.current?.dirty()));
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
    const result = api.entry(worldId, id,true);
    readback.current = { worldId, id, revision: revision + 1, result };
    return workspaceState(await result, entries);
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
  const related = detail.linked.map(link => ({ relation: link.kind === 'relation', href: pathFor(link.worldId, 'wiki', link.id), title: link.title }));
  const details = <>
    {detail.object.fields['sys.kind']?.[0] !== 'relation' && <AddRelation ref={relation} state={state} worldId={worldId} id={id} entries={entries} execute={execute} />}
    <details className="wiki-disclosure">
      <summary><Folder aria-hidden />目录位置<ChevronRight aria-hidden /></summary>
      <div className="wiki-disclosure-body">
        <div className="wiki-action-row">
          <label className="wiki-control">添加到<select value={destination} onChange={event => setDestination(event.target.value)} disabled={busy || Boolean(pending)}>
            <option value="">选择文件夹</option>{entries.filter(entry => entry.folder && entry.id !== id).map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
          </select></label>
          <Button size="sm" variant="outline" disabled={busy || (!destination && !pending)} onClick={() => void updatePosition(false)}>{pending ? '核对并重试原保存' : '添加位置'}</Button>
        </div>
        <div className="wiki-action-row">
          <label className="wiki-control">已有位置<select value={source} onChange={event => setSource(event.target.value)} disabled={busy || Boolean(pending)}>
            <option value="">选择要移除的位置</option>{summary?.locations.map(parent => <option key={parent} value={parent}>{entries.find(entry => entry.id === parent)?.title ?? parent}</option>)}
          </select></label>
          <Button size="sm" variant="outline" disabled={busy || !source || Boolean(pending)} onClick={() => void updatePosition(true)}>移除此位置</Button>
        </div>
        {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
      </div>
    </details>
    <div className="wiki-actions wiki-history-action"><Button asChild variant="ghost" size="sm"><a href={pathFor(worldId, 'history', id)}><History />{t("viewHistory")}</a></Button></div>
  </>;
  return <WikiPreviewContext.Provider value={target => { const entry = summaries.find(entry => entry.id === target); if (entry) pin(entry); }}>
    <WikiPreviewLoader.Provider value={target => entryNotesFromSummary(summaries, worldId, target)}>
      <WikiEntry ref={editor} object={detail.object} state={state} execute={execute} onOpen={open} loadVersion={entryVersion} loadVersions={api.versions}
        workbench={{ toolbar, active, linked: detail.linked, blocked: busy || Boolean(pending), details, related, quote, readStatus: <ReadStatus {...item} />,
          article: { section: locations[0] ?? 'Wiki', title: summary?.title ?? titleOf(state, detail.object),
            kind: summary?.folder ? '文件夹' : classification, location: locations.slice(1).join('、') || undefined } }} />
    </WikiPreviewLoader.Provider>
  </WikiPreviewContext.Provider>;
});

const AddRelation = forwardRef<DirtyHandle, {
  state: ReturnType<typeof workspaceState>; worldId: string; id: string; entries: DirectoryEntry[];
  execute(command: WorkspaceCommand): Promise<unknown>;
}>(function AddRelation({ state, worldId, id, entries, execute }, ref) {
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [pending, setPending] = useState<WorkspaceCommand>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useDirtyGuard(ref, () => busy || Boolean(pending || name || target));
  async function submit() {
    setBusy(true); setError('');
    try {
      const prepared = pending ?? newObject(state, worldId, name, 'relation', [id], [target]).command;
      await execute(prepared);
      setPending(undefined); setName(''); setTarget('');
    } catch (cause) {
      setPending(cause instanceof UncertainWorkspaceSave ? cause.command : undefined);
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  return <details className="wiki-disclosure">
    <summary><Link2 aria-hidden />添加关系<ChevronRight aria-hidden /></summary>
    <form className="wiki-disclosure-body" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="wiki-form-grid">
        <label className="wiki-control">关系名称<Input value={name} required disabled={busy || Boolean(pending)} onChange={event => setName(event.target.value)} /></label>
        <label className="wiki-control">关系目标<select value={target} required disabled={busy || Boolean(pending)} onChange={event => setTarget(event.target.value)}>
          <option value="">选择条目</option>
          {entries.filter(entry => entry.kind === 'entry' && entry.id !== id && !entry.relationDefinition).map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
        </select></label>
      </div>
      {error && <p role="alert">未保存。{error}</p>}
      <div className="wiki-actions"><Button size="sm" disabled={busy || (!name.trim() || !target) && !pending}>{pending ? '核对并重试原保存' : '保存关系'}</Button></div>
    </form>
  </details>;
});

async function entryNotesFromSummary(entries: DirectoryEntry[], worldId: string, id: string) {
  return entryNotes(await api.entry(entries.find(entry => entry.id === id)?.worldId ?? worldId, id,true));
}

export const LiveDefinitions = forwardRef<DirtyHandle, WikiProps>(function LiveDefinitions({ worldId, entries, active, revision }, ref) {
  const root = useWorkspaceRead(worldId, () => api.entry(worldId, worldId,true), active, revision);
  return <Page title="字段定义"><ReadStatus {...root} />{root.data && <WikiDefinitions ref={ref} state={workspaceState(root.data, entries)} worldId={worldId} execute={command => saveWorkspace(command, async () => {
    const next = await api.entry(worldId, worldId,true);
    root.retry();
    return workspaceState(next, entries);
  })} />}</Page>;
});

export function LiveHistory({ worldId, id, entries, active, revision, selected }: Pick<WikiProps, 'worldId' | 'entries' | 'active' | 'revision'> & { id?: string; selected?: number }) {
  const {t}=useLanguage();
  const history = useWorkspaceRead(id ? worldId + ':' + id : '', () => api.history(worldId, id!), active, revision);
  return <Page title={t("history")}>
    {id ? <><HistoryStatus {...history} />
      {history.data?.history.length === 0 && <p className="panel-empty">{t("emptyHistory")}</p>}
      {history.data?.history.map(record => <HistoryRow key={record.operationId} worldId={worldId} record={record} />)}
    </> : <>
      <WorldHistory worldId={worldId} revision={revision} active={active} selected={selected} />
      <Card size="sm" className="workspace-section"><CardContent className="asset-list">
        {entries.map(entry => <ResourceRow key={entry.id} href={pathFor(worldId, 'history', entry.id)} title={entry.title} />)}
      </CardContent></Card>
    </>}
  </Page>;
}

function HistoryRow({ record, worldId }: { record: EntryHistoryRecord; worldId: string }) {
  const {t,date}=useLanguage();
  return <Collapsible className="live-box">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span>{t('revision',{revision:record.revision})} · {date(record.createdAt)}</span>
      <CollapsibleTrigger asChild><Button variant="outline" size="sm">{t('viewChanges')}</Button></CollapsibleTrigger>
    </div>
    <CollapsibleContent>
      <HistoryActions record={record} worldId={worldId} />
      {record.changes.map(change => <div className="wiki-history-pair" key={change.id}>
        <div><h3>{t('before')}</h3><HistoryVersion object={change.before as ContentObject | null} snapshot={record.snapshots.before} /></div>
        <div><h3>{t('after')}</h3><HistoryVersion object={change.after as ContentObject | null} snapshot={record.snapshots.after} /></div>
      </div>)}
    </CollapsibleContent>
  </Collapsible>;
}

function HistoryVersion({ object, snapshot }: { object: ContentObject | null; snapshot: HistoricalEntry | null }) {
  const {t}=useLanguage();
  return object && snapshot ? <>
    <p>{snapshot.title}</p>
    {snapshot.bodies.map((body, index) => <HistoryBody key={index} body={body} />)}
    <details><summary>{t('raw')}</summary><pre>{JSON.stringify(Object.fromEntries(Object.entries(object.fields).filter(([field]) => !field.startsWith('sys.'))), null, 2)}</pre></details>
  </> : <p>{t('absent')}</p>;
}

function HistoryBody({ body }: { body: HistoricalEntry['bodies'][number] }) {
  const {t}=useLanguage();
  const notes = useWorkspaceRead(body.worldId + ':' + body.resourceId + ':' + body.version, async () => {
    const version = await api.resourceVersion(body.worldId, body.resourceId, body.version);
    try { return { text: resourceText({ ...emptyState, resourceVersions: [version] }, body.resourceId, body.version) }; }
    catch { return { text: undefined }; }
  });
  return <div><small>{body.label}</small><HistoryStatus {...notes} />
    {notes.data && (notes.data.text === undefined ? <p>{t("decode")}</p> : <pre>{notes.data.text}</pre>)}
  </div>;
}
