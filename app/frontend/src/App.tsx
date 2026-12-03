import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, Cable, FileText, ListTree, PanelLeft, Shield, SlidersHorizontal, Sparkles } from 'lucide-react';
import type { DirectoryEntry, WorldList, WorldSummary } from '../../contracts/workspace-read.ts';
import { api } from './api.ts';
import { useDirtyGuard, type DirtyHandle } from './hooks/useDirtyGuard.ts';
import { useWebUpdate } from './hooks/useWebUpdate.ts';
import { WikiPreviewCard, WikiPreviewLoader } from './WikiMarkdown.tsx';
import { AssistantDock, type Quote } from './mage-tower/components/assistant-dock.tsx';
import { LiveSearch } from './mage-tower/components/live-search.tsx';
import { LiveTab } from './mage-tower/components/live-tab.tsx';
import { FileLinks } from './mage-tower/components/live-space.tsx';
import { EntryLinks } from './mage-tower/components/live-wiki.tsx';
import { ReadStatus } from './mage-tower/components/live-world.tsx';
import { NavigationSheet } from './mage-tower/components/navigation-sheet.tsx';
import { OpenTabs } from './mage-tower/components/open-tabs.tsx';
import { WorkspaceNavigation } from './mage-tower/components/workspace-nav.tsx';
import { Button } from './mage-tower/components/ui/button.tsx';
import { Sidebar, SidebarContent, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from './mage-tower/components/ui/sidebar.tsx';
import { Tabs, TabsContent } from './mage-tower/components/ui/tabs.tsx';
import { TooltipProvider } from './mage-tower/components/ui/tooltip.tsx';
import { useWorkbenchNavigation, viewKey } from './mage-tower/hooks/use-workbench-navigation.ts';
import { CollaborationContext, useCollaboration } from './mage-tower/hooks/use-collaboration.ts';
import { useCreationChat } from './mage-tower/hooks/use-creation-chat.ts';
import { emptyState, entryNotes, useWorkspaceRead, workspaceState } from './mage-tower/workspace-data.ts';
import { directoryFor, pathFor, routeFor, settingSections, viewTitle, type View } from './mage-tower/world.ts';

const settingIcons = { collaboration: SlidersHorizontal, model: Cable, protection: Shield };

export default function App() {
  const { current, openTabs, tabs, open, close, move, expansion } = useWorkbenchNavigation();
  const [revision, setRevision] = useState(0);
  const [confirmed, setConfirmed] = useState<WorldList>();
  const [directories, setDirectories] = useState<Record<string, DirectoryEntry[]>>({});
  const [fileNames, setFileNames] = useState<Record<string, string>>({});
  const [drawer, setDrawer] = useState<'main' | 'directory' | null>(null);
  const [search, setSearch] = useState(false);
  const [assistant, setAssistant] = useState<'closed' | 'docked' | 'floating'>('closed');
  const [articleActions, setArticleActions] = useState<HTMLDivElement | null>(null);
  const [collaborationOpened, setCollaborationOpened] = useState(false);
  const chat = useCreationChat();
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
  const showCollaboration = assistant !== 'closed' || Boolean(world && current.area === 'create') || openTabs.some(tab => tab.area === 'settings' || tab.area === 'tasks');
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
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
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
    setDeleted={setWorldDeleted} onNavigate={navigate} onSearch={() => { setDrawer(null); setSearch(true); }} expansion={expansion} />;
  const treeTitle = tree === 'settings' ? '设置' : tree === 'wiki' ? 'Wiki 目录' : '资料目录';
  const directory = tree && <>
    <SidebarHeader className="tree-header"><h2>{treeTitle}</h2></SidebarHeader>
    <SidebarContent className="navigation-scroll tree-scroll">
      {tree === 'settings' ? <SidebarMenu aria-label="设置分类">{settingSections.map(([key, name]) => {
        const Icon = settingIcons[key];
        const href = pathFor(current.world, 'settings', key);
        return <SidebarMenuItem key={key}><SidebarMenuButton asChild isActive={current.item === key}>
          <a href={href} aria-current={current.item === key ? 'page' : undefined} onClick={event => { event.preventDefault(); navigate(href); }}><Icon />{name}</a>
        </SidebarMenuButton></SidebarMenuItem>;
      })}</SidebarMenu> : <>
        <ReadStatus {...(tree === 'wiki' ? index : files)} />
        {tree === 'wiki' ? <>
          <SidebarMenu><SidebarMenuItem><SidebarMenuButton asChild isActive={current.item === 'index'}>
            <a href={pathFor(current.world, 'wiki', 'index')} aria-current={current.item === 'index' ? 'page' : undefined}><BookOpen />全部条目</a>
          </SidebarMenuButton></SidebarMenuItem></SidebarMenu>
          <EntryLinks worldId={current.world} entries={currentEntries} selected={current.item} expansion={expansion} navigate={navigate} />
        </> : <>
          <SidebarMenu><SidebarMenuItem><SidebarMenuButton asChild isActive={current.item === 'files'}>
            <a href={pathFor(current.world, 'space', 'files')} aria-current={current.item === 'files' ? 'page' : undefined}><FileText />全部资料</a>
          </SidebarMenuButton></SidebarMenuItem></SidebarMenu>
          <FileLinks worldId={current.world} files={files.data?.files ?? []} selected={current.item} expansion={expansion} navigate={navigate} />
        </>}
      </>}
    </SidebarContent>
  </>;

  const visiblePins = pinned.filter(entry => entry.worldId === current.world);
  const previewState = workspaceState({
    object: { id: '', worldId: current.world, fields: {} }, linked: [], revision: 0,
    definitions: emptyState.definitions, resources: [], versions: [],
  }, [...currentEntries, ...visiblePins]);
  const readPreview = async (id: string) => entryNotes(await api.entry(currentEntries.find(entry => entry.id === id)?.worldId ?? current.world, id));

  return <CollaborationContext.Provider value={collaboration}><TooltipProvider delayDuration={350}><SidebarProvider className="workbench-provider">
    <div className="workbench-grid" data-assistant={assistant} data-context={Boolean(tree)} onClick={followLink}>
      <Sidebar collapsible="none" className="directory-panel" role="complementary" aria-label="左侧导航">{navigation}</Sidebar>
      {tree && <Sidebar collapsible="none" className="context-panel" role="complementary" aria-label="功能目录">{directory}</Sidebar>}
      <main className="workspace-main"><Tabs value={activeTab} onValueChange={navigate} className="workspace-layout">
        <header className="workspace-bar">
          <NavigationSheet open={drawer === 'main'} onOpenChange={value => setDrawer(value ? 'main' : null)} label="展开导航" title="工作台导航" icon={PanelLeft}>{navigation}</NavigationSheet>
          {tree && <NavigationSheet open={drawer === 'directory'} onOpenChange={value => setDrawer(value ? 'directory' : null)} label={'打开' + treeTitle} title={treeTitle} icon={ListTree} triggerClassName="context-directory-trigger">{directory}</NavigationSheet>}
          <OpenTabs tabs={tabs} current={activeTab} select={navigate} close={key => {
            if (!handles.current[key]?.dirty() || window.confirm('关闭此页签会放弃尚未保存的内容。确定关闭吗？')) close(key);
          }} move={move} labelFor={label} />
          <div className="workspace-actions"><div className="article-toolbar-slot" ref={setArticleActions} />{assistant === 'closed' && <Button ref={assistantToggle} variant="outline" size="sm" onClick={() => setAssistant('docked')}><Sparkles /> AI</Button>}</div>
        </header>
        {updateAvailable && <div className="workspace-update" role="status"><span>页面已有新版本。请先保存草稿，再刷新。</span><Button size="sm" variant="outline" onClick={() => location.reload()}>刷新使用新版</Button></div>}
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
                revision={revision} changed={changed} refresh={refresh} navigate={navigate} pin={pin} quote={quote} articleActions={articleActions}
                begin={attachment => attachment ? quote(attachment) : setAssistant(mode => mode === 'closed' ? 'docked' : mode)} />
            </div>
          </TabsContent>;
        })}
      </Tabs></main>
      {assistant !== 'closed' && <AssistantDock key={'assistant:' + current.world} floating={assistant === 'floating'} toggleFloating={() => setAssistant(mode => mode === 'floating' ? 'docked' : 'floating')}
        close={() => { returnFocus.current = true; setAssistant('closed'); }}
        worldId={world?.id ?? ''} navigate={navigate} revision={revision} draft={chat.draft(current.world)}
        edit={value => chat.edit(current.world, value)} removeQuote={item => chat.removeQuote(current.world, item)}
        send={(sessionId, modelRevision, mode) => { if (world) void chat.send(world.id, world.name, sessionId, modelRevision, collaboration.act, mode); }}
        openFile={item => navigate(pathFor(item.worldId, 'space', item.resourceId, item.version, item.start !== undefined && item.end !== undefined ? { start: item.start, end: item.end } : undefined))} />}
      <LiveSearch key={'search:' + current.world} worldId={world?.id ?? ''} open={search} close={() => setSearch(false)} navigate={navigate} />
      {world && visiblePins.length > 0 && createPortal(<div className="wiki-previews"><WikiPreviewLoader.Provider value={readPreview}>{visiblePins.map((entry, position) =>
        <WikiPreviewCard key={entry.id} id={entry.id} index={position} state={previewState}
          onOpen={id => navigate(pathFor(currentEntries.find(item => item.id === id)?.worldId ?? entry.worldId, 'wiki', id))}
          onClose={() => setPinned(previous => previous.filter(item => item.id !== entry.id))} />)}
      </WikiPreviewLoader.Provider></div>, document.body)}
    </div>
  </SidebarProvider></TooltipProvider></CollaborationContext.Provider>;
}
