import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { DirectoryEntry, WorldList, WorldSummary } from '../../contracts/workspace-read.ts';
import { api } from './api.ts';
import { useDirtyGuard, type DirtyHandle } from './hooks/useDirtyGuard.ts';
import { useWebUpdate } from './hooks/useWebUpdate.ts';
import { WikiPreviewCard, WikiPreviewLoader } from './WikiMarkdown.tsx';
import { AssistantDock, type Quote } from './mage-tower/components/assistant-dock.tsx';
import { LiveSearch } from './mage-tower/components/live-search.tsx';
import { LiveTab } from './mage-tower/components/live-tab.tsx';
import { DirectoryTree } from './mage-tower/components/directory-tree.tsx';
import { ReadStatus } from './mage-tower/components/live-world.tsx';
import { WorkbenchFrame } from './mage-tower/components/workbench-frame.tsx';
import { WorkspaceNavigation } from './mage-tower/components/workspace-nav.tsx';
import { Button } from './mage-tower/components/ui/button.tsx';
import { TabsContent } from './mage-tower/components/ui/tabs.tsx';
import { useWorkbenchNavigation, viewKey } from './mage-tower/hooks/use-workbench-navigation.ts';
import { CollaborationContext, useCollaboration } from './mage-tower/hooks/use-collaboration.ts';
import { useCreationChat } from './mage-tower/hooks/use-creation-chat.ts';
import { useWorldFavorites } from './mage-tower/hooks/use-world-favorites.ts';
import { emptyState, entryNotes, useWorkspaceRead, workspaceState } from './mage-tower/workspace-data.ts';
import { directoryFor, pathFor, routeFor, viewTitle, type View } from './mage-tower/world.ts';

export default function App() {
  const { current, openTabs, tabs, open, close, move, expansion } = useWorkbenchNavigation();
  const [revision, setRevision] = useState(0);
  const [confirmed, setConfirmed] = useState<WorldList>();
  const [directories, setDirectories] = useState<Record<string, DirectoryEntry[]>>({});
  const [fileNames, setFileNames] = useState<Record<string, string>>({});
  const [drawer, setDrawer] = useState<'main' | 'tree' | null>(null);
  const [search, setSearch] = useState(false);
  const [assistant, setAssistant] = useState<'closed' | 'docked' | 'floating'>('closed');
  const [articleActions, setArticleActions] = useState<HTMLDivElement | null>(null);
  const [collaborationOpened, setCollaborationOpened] = useState(false);
  const chat = useCreationChat();
  const { favorites, toggleFavorite } = useWorldFavorites();
  const [pinned, setPinned] = useState<DirectoryEntry[]>([]);
  const handles = useRef<Record<string, DirtyHandle | null>>({});
  const assistantToggle = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const updateAvailable = useWebUpdate();
  const worlds = useWorkspaceRead('worlds', api.worlds, true, revision);
  const list = confirmed && confirmed.revision >= (worlds.data?.revision ?? -1) ? confirmed : worlds.data;
  const world = list?.worlds.find(entry => entry.id === current.world);
  const deletedWorld = list?.deletedWorlds?.find(entry => entry.id === current.world);
  const selectedWorld = world ?? { id: deletedWorld ? '' : current.world, name: deletedWorld?.name ?? (current.world ? '世界' : '选择世界') };
  const activeTab = viewKey(current);
  const tree = world || !current.world ? directoryFor(current) : null;
  const needEntries = current.area === 'wiki' && current.item !== 'overview' && current.item !== 'timeline' || current.area === 'history';
  const index = useWorkspaceRead(needEntries && world ? world.id : '', () => api.directory(current.world), true, revision);
  const files = useWorkspaceRead(tree === 'space' ? current.world : '', () => api.files(current.world), true, revision);
  const currentEntries = index.data?.entries ?? directories[current.world] ?? [];
  const changed = () => setRevision(value => value + 1);
  const showCollaboration = assistant !== 'closed' || Boolean(world && ['create', 'home'].includes(current.area)) || openTabs.some(tab => tab.area === 'settings' || tab.area === 'tasks');
  const collaboration = useCollaboration(showCollaboration || collaborationOpened, changed);
  const refresh = (next: WorldList) => { setConfirmed(old => !old || next.revision >= old.revision ? next : old); changed(); };

  async function setWorldDeleted(entry: WorldSummary, deleted: boolean) {
    const draft = chat.draft(entry.id);
    if (deleted && (draft.message.trim() || draft.quotes.length || draft.pending || openTabs.some(tab => tab.world === entry.id && handles.current[viewKey(tab)]?.dirty())))
      throw new Error('这个世界有未保存内容。请保存或清空草稿后再删除。');
    const currentList = await api.worlds();
    const source = deleted ? currentList.worlds : currentList.deletedWorlds ?? [];
    if (source.some(world => world.id === entry.id)) {
      await api.execute({
        operationId: crypto.randomUUID(), baseRevision: currentList.revision, worldId: entry.id,
        changes: [{ type: 'world.set-deleted', id: entry.id, deleted }],
      });
    }
    refresh(await api.worlds());
    if (deleted && routeFor(location.hash).world === entry.id) open(pathFor('', 'home'));
  }

  useEffect(() => { if (showCollaboration) setCollaborationOpened(true); }, [showCollaboration]);
  useEffect(() => { if (index.data) setDirectories(previous => ({ ...previous, [current.world]: index.data!.entries })); }, [index.data]);
  useEffect(() => {
    if (files.data) setFileNames(previous => ({ ...previous, ...Object.fromEntries(files.data!.files.map(file => [file.id, file.path])) }));
  }, [files.data]);
  useEffect(() => {
    window.addEventListener('focus', changed);
    return () => window.removeEventListener('focus', changed);
  }, []);
  useLayoutEffect(() => {
    if (assistant === 'closed' && returnFocus.current) { returnFocus.current = false; assistantToggle.current?.focus(); }
  }, [assistant]);
  useDirtyGuard(undefined, () => Boolean(chat.dirty));

  function navigate(path: string, replace = false) {
    const target = viewKey(routeFor(path));
    if (target === activeTab) { setDrawer(null); return; }
    const replaceCurrent = replace && !openTabs.some(tab => viewKey(tab) === target);
    if (replaceCurrent && handles.current[activeTab]?.dirty() && !window.confirm('此页签有未保存内容。确定放弃并打开目标条目吗？')) return;
    setDrawer(null);
    if (matchMedia('(max-width: 840px)').matches) setAssistant(mode => mode === 'docked' ? 'closed' : mode);
    open(path, replaceCurrent);
  }
  function followLink(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !(event.target instanceof Element)) return;
    const href = event.target.closest('a')?.getAttribute('href');
    if (href && /^#(?:world\/|home\/|create\/|wiki\/|space\/|history\/|settings\/|tasks\/)/.test(href)) {
      event.preventDefault();
      navigate(href);
    }
  }
  function quote(value: Quote) {
    chat.addQuote(value);
    setAssistant(mode => mode === 'closed' ? 'docked' : mode);
  }
  function pin(entry: DirectoryEntry) {
    setPinned(previous => previous.some(item => item.id === entry.id) ? previous : [...previous, entry]);
  }
  function label(tab: View) {
    const entries = tab.world === current.world ? currentEntries : directories[tab.world] ?? [];
    return (tab.area === 'wiki' && entries.find(entry => entry.id === tab.item)?.title)
      || (tab.area === 'space' && fileNames[tab.item]?.split('/').at(-1))
      || (tab.area === 'wiki' && tab.item === 'definitions' ? '字段定义' : viewTitle(tab));
  }

  const navigation = <WorkspaceNavigation current={current} world={selectedWorld} worlds={list?.worlds ?? []} deletedWorlds={list?.deletedWorlds ?? []}
    favorites={favorites} toggleFavorite={toggleFavorite}
    setDeleted={setWorldDeleted} onNavigate={navigate} onSearch={() => { setDrawer(null); setSearch(true); }} expansion={expansion} />;
  const treeTitle = tree === 'settings' ? '设置' : tree === 'wiki' ? 'Wiki 目录' : '资料目录';
  const directory = tree && <DirectoryTree key={tree} type={tree} title={treeTitle} current={current}
    entries={currentEntries} files={files.data?.files ?? []} expansion={expansion} navigate={navigate}
    status={tree !== 'settings' && <ReadStatus {...(tree === 'wiki' ? index : files)} />} />;

  const visiblePins = pinned.filter(entry => entry.worldId === current.world);
  const previewState = workspaceState({
    object: { id: '', worldId: current.world, fields: {} }, linked: [], revision: 0,
    definitions: emptyState.definitions, resources: [], versions: [],
  }, [...currentEntries, ...visiblePins]);
  const readPreview = async (id: string) => entryNotes(await api.entry(currentEntries.find(entry => entry.id === id)?.worldId ?? current.world, id));

  return <CollaborationContext.Provider value={collaboration}>
    <WorkbenchFrame
      directory={navigation} tree={directory} treeTitle={treeTitle} drawer={drawer} setDrawer={setDrawer}
      tabs={tabs} activeTab={activeTab} navigate={navigate} move={move} labelFor={label} followLink={followLink}
      close={key => {
        if (!handles.current[key]?.dirty() || window.confirm('关闭此页签会放弃尚未保存的内容。确定关闭吗？')) close(key);
      }}
      assistantMode={assistant} assistantToggle={assistantToggle} openAssistant={() => setAssistant('docked')}
      toolbar={<div className="article-toolbar-slot" ref={setArticleActions} />}
      notice={updateAvailable && <div className="workspace-update" role="status"><span>页面已有新版本。请先保存草稿，再刷新。</span><Button size="sm" variant="outline" onClick={() => location.reload()}>刷新使用新版</Button></div>}
      assistant={assistant !== 'closed' && <AssistantDock key={current.world} floating={assistant === 'floating'} toggleFloating={() => setAssistant(mode => mode === 'floating' ? 'docked' : 'floating')}
        close={() => { returnFocus.current = true; setAssistant('closed'); }}
        worldId={world?.id ?? ''} navigate={navigate} revision={revision} draft={chat.draft(current.world)}
        edit={value => chat.edit(current.world, value)} removeQuote={item => chat.removeQuote(current.world, item)}
        send={(sessionId, modelRevision, mode) => { if (world) void chat.send(world.id, world.name, sessionId, modelRevision, collaboration.act, mode); }}
        openFile={item => navigate(pathFor(item.worldId, 'space', item.resourceId, item.version, item.start !== undefined && item.end !== undefined ? { start: item.start, end: item.end } : undefined))} />}
      overlays={<>
        <LiveSearch key={current.world} worldId={world?.id ?? ''} open={search} close={() => setSearch(false)} navigate={navigate} />
        {world && visiblePins.length > 0 && createPortal(<div className="wiki-previews"><WikiPreviewLoader.Provider value={readPreview}>{visiblePins.map((entry, position) =>
          <WikiPreviewCard key={entry.id} id={entry.id} index={position} state={previewState}
            onOpen={id => navigate(pathFor(currentEntries.find(item => item.id === id)?.worldId ?? entry.worldId, 'wiki', id))}
            onClose={() => setPinned(previous => previous.filter(item => item.id !== entry.id))} />)}
        </WikiPreviewLoader.Provider></div>, document.body)}
      </>}
    >
      {openTabs.map(tab => {
          const key = viewKey(tab);
          const active = key === activeTab;
          const deleted = list?.deletedWorlds?.find(entry => entry.id === tab.world);
          return <TabsContent forceMount key={key} value={key} className="workspace-scroll live-tab" hidden={!active}>
            {deleted && <section className="reading-page"><header className="reading-header"><h1>{deleted.name}</h1>
              <p className="reading-description">此世界已删除。可以在世界下拉菜单的「管理世界」中恢复。</p>
              <Button asChild variant="outline" size="sm"><a href={pathFor('', 'home')}>返回所有世界</a></Button>
            </header></section>}
            <div hidden={Boolean(deleted)} inert={Boolean(deleted)}>
              <LiveTab ref={handle => { handles.current[key] = handle; }} tab={active ? current : tab}
                world={list?.worlds.find(entry => entry.id === tab.world) ?? deleted} list={list} loading={worlds.loading || !list && !worlds.error} error={worlds.error}
                retry={worlds.retry} active={active && !deleted} entries={tab.world === current.world ? currentEntries : directories[tab.world] ?? []}
                revision={revision} changed={changed} refresh={refresh} navigate={navigate} pin={pin} quote={quote} articleActions={articleActions} recent={openTabs}
                begin={attachment => attachment ? quote(attachment) : setAssistant(mode => mode === 'closed' ? 'docked' : mode)} />
            </div>
          </TabsContent>;
      })}
    </WorkbenchFrame>
  </CollaborationContext.Provider>;
}
