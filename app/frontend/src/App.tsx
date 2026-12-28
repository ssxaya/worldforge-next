import {useLanguage} from './language.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
  Ellipsis,
  ListTree,
  PanelLeft,
  Pencil,
  Paperclip,
  Sparkles,
} from "lucide-react"
import { AssistantDock, type Quote } from "@/components/assistant-dock"
import { RevisionContext } from "./components/revision-context"
import { LiveAssistantDock } from "@/components/live-assistant-dock"
import { LiveCollaborationSettings, LiveTasks, statuses } from "@/components/live-collaboration"
import { SettingsDirectory } from "@/components/settings-directory"
import { CollaborationContext, useCollaboration } from "@/hooks/use-collaboration"
import { chatWorld, currentConversation, useCreationChat } from "@/hooks/use-creation-chat"
import { ReadingPage, SelectedSource } from "@/components/article-view"
import { DirectoryTree } from "@/components/directory-tree"
import { fileLabel, ReadStatus, wikiRows } from "@/components/live-workspace"
import { isLiveWorldTab, LiveWorldTab } from "@/components/live-world-tabs"
import type { ResourceQuote } from "@/components/live-space"
import { useDirtyGuard, type DirtyHandle } from "@/hooks/useDirtyGuard"
import { api, WORKSPACE_CHANGED } from "@/api"
import { emptyState, entryNotes, errorText, readEntryNotes, saveWorkspace, useWorkspaceRead, workspaceState } from "@/workspace-data"
import { WikiPreviewCard, WikiPreviewLoader } from "@/WikiMarkdown"
import { WorldForm } from "@/components/live-world"
import { WorldSwitch } from "@/components/world-switch"
import { useWorldFavorites } from "@/hooks/use-world-favorites"
import type { DirectoryEntry, WorldList, WorldSummary } from "../../contracts/workspace-read"
import { NavigationSheet } from "@/components/navigation-sheet"
import { OpenTabs } from "@/components/open-tabs"
import {
  DraftPage,
  SettingsPage,
  type Collaboration,
  type WorldDraft,
} from "@/components/module-view"
import { WorkspaceNavigation } from "@/components/workspace-nav"
import {
  ChangeHistory,
  ChecksPage,
  DraftsIndex,
  HomeDashboard,
  Page,
  ResourceRow,
  SourcesIndex,
  SpaceOverview,
  TaskQueue,
  TimelinePage,
  WikiIndex,
  WorldOverview,
} from "@/components/workspace-pages"
import { WorkspaceSearch } from "@/components/workspace-tools"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Sidebar, SidebarProvider } from "@/components/ui/sidebar"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  useWorkbenchNavigation,
  viewKey,
} from "@/hooks/use-workbench-navigation"
import {
  articles,
  directoryFor,
  emptyWorld,
  pathFor,
  readSession,
  sampleWorld,
  settingSections,
  viewTitle,
  writeSession,
  type ArticleId,
  type Change,
  type SourceId,
  type SettingSection,
  type World,
} from "@/world"

type Edits = Partial<Record<ArticleId, string>>
type EditLog = { editions: Edits; changes: Change[] }
type Conversation = { message: string; quotes: Quote[] }
const storage = {
  worlds: "mage-tower-workbench.worlds",
  log: "mage-tower-workbench.edit-log",
  drafts: "mage-tower-workbench.world-draft",
}
const emptyDraft = { name: "", notes: "" }
const demo = new URLSearchParams(location.search).get("demo") === "1"
const emptyConversation: Conversation = { message: "", quotes: [] }
const initialSettings: Collaboration = {
  access: "先询问",
  initiative: "按需回应",
  participation: "协助起草",
}

const emptyFiles: import('../../contracts/workspace.ts').Resource[]=[]
export default function App() {
  const {t}=useLanguage()
  const [demoWorlds, setWorlds] = useState(() => [
    sampleWorld,
    ...readSession<World[]>(storage.worlds, []),
  ])
  const [revision, setRevision] = useState(0)
  const [creationMode, setCreationMode] = useState<"suggest" | "apply">(() => {
    try { if (localStorage.getItem("worldforge.creation-mode") === "apply") return "apply" }
    catch { /* The current tab can still use the preference. */ }
    return "suggest"
  })
  function updateCreationMode(mode: "suggest" | "apply") {
    setCreationMode(mode)
    try { localStorage.setItem("worldforge.creation-mode", mode) }
    catch { /* The current tab can still use the preference. */ }
  }
  useEffect(() => {
    if (demo) return
    const changed = () => setRevision(value => value + 1)
    window.addEventListener(WORKSPACE_CHANGED, changed)
    window.addEventListener("focus", changed)
    return () => {
      window.removeEventListener(WORKSPACE_CHANGED, changed)
      window.removeEventListener("focus", changed)
    }
  }, [])
  const worldList = useWorkspaceRead(demo ? "" : "worlds", api.worlds, true, revision)
  const [confirmed, setConfirmed] = useState<WorldList>()
  const list = confirmed && confirmed.revision >= (worldList.data?.revision ?? -1) ? confirmed : worldList.data
  const liveWorlds = useMemo(() => (list?.worlds ?? [])
    .map(world => ({ id: world.id, name: world.name, notes: "" })), [list])
  const { favorites, toggleFavorite } = useWorldFavorites()
  const worlds = demo ? demoWorlds : liveWorlds
  const { current, tabs, openTabs, open, close, move, expansion } = useWorkbenchNavigation(worlds, demo)
  const { area, item } = current
  const currentSummary = list?.worlds.find(entry => entry.id === current.world)
  const deleted = list?.deletedWorlds?.find(entry => entry.id === current.world)
  const blueprint = useWorkspaceRead(demo ? "" : current.world, async () => readEntryNotes(await api.entry(current.world, current.world,true)), !deleted && (area === "home" || item === "overview"), revision)
  const world =
    worlds.find((entry) => entry.id === current.world) ?? (demo ? sampleWorld : emptyWorld)
  const displayedWorld = !demo && blueprint.data ? { ...world, notes: blueprint.data.notes } : world
  const wiki = useWorkspaceRead(demo ? "" : current.world, () => api.directory(current.world), true, revision)
  const [searchOpen, setSearchOpen] = useState(false)
  const [pickingFiles,setPickingFiles]=useState(false)
  const needFiles=area==="space" || area==="home" || area==="create" || searchOpen || pickingFiles
  const files = useWorkspaceRead(demo ? "" : current.world, () => api.files(current.world), needFiles, revision)
  const entries = wiki.data?.entries ?? []
  const wikiEntries = wikiRows(entries)
  const fileEntries = files.data?.files.map(file => ({ id: file.id, ...fileLabel(file.path) })) ?? []
  const worldLanding = <Page title="我的世界">
    <ReadStatus {...worldList} />
    {list?.worlds.map(entry => <ResourceRow key={entry.id} href={pathFor(entry.id, entry.status === "draft" ? "create" : "home")} title={entry.name} description={entry.status === "draft" ? "草案" : undefined} />)}
    {worldList.data && worlds.length === 0 && <p className="panel-empty">还没有世界。</p>}
    <Button size="sm" asChild><a href={pathFor("", "create")}>创建世界</a></Button>
  </Page>
  const draftsLanding = <Page title="草案">
    <ReadStatus {...worldList} />
    {list?.worlds.filter(entry => entry.status === "draft").map(entry => <ResourceRow key={entry.id} href={pathFor(entry.id, "create")} title={entry.name} description="继续草案" />)}
    {list && !list.worlds.some(entry => entry.status === "draft") && <p className="panel-empty">还没有保存的草案。</p>}
    <Button size="sm" asChild><a href={pathFor("", "create")}>创建世界</a></Button>
  </Page>
  const isSample = world.id === sampleWorld.id
  const activeTab = viewKey(current)
  const [toolbar, setToolbar] = useState<HTMLSpanElement | null>(null)
  const editors = useRef(new Map<string, DirtyHandle>())
  const scroll = useRef<HTMLDivElement>(null)
  const assistantToggle = useRef<HTMLButtonElement>(null)
  const returnAssistantFocus = useRef(false)
  const [drawer, setDrawer] = useState<"main" | "tree" | null>(null)
  const [pins, setPins] = useState<DirectoryEntry[]>([])
  const [assistantMode, setAssistantMode] = useState<
    "closed" | "docked" | "floating"
  >("closed")
  const assistantOpen = assistantMode !== "closed"
  const chat = useCreationChat()
  const collaboration = useCollaboration(!demo && (assistantOpen || searchOpen || Boolean(current.world) && area === "home" ||
    openTabs.some(tab => ["tasks", "settings", "create", "history"].includes(tab.area) || tab.area === "space" && ["checks","overview"].includes(tab.item))),
    () => setRevision(value => value + 1))
  const worldTasks = collaboration.view?.tasks.filter(task => chatWorld(task) === current.world) ?? []
  const lastTask = worldTasks.at(-1)
  const currentEntry = !demo && area === "wiki" && currentSummary?.status === "created" &&
    collaboration.view?.worldAgentEnabled !== false && entries.find(entry => entry.id === item && entry.worldId === current.world)
  const currentDraft = chat.draft(current.world)
  useDirtyGuard(undefined, () => !demo && chat.dirty)
  const [log, setLog] = useState(() =>
    readSession<EditLog>(storage.log, {
      editions: readSession<Edits>("mage-tower-workbench.editions", {}),
      changes: [],
    })
  )
  const [drafts, setDrafts] = useState<Edits>({})
  const [conversations, setConversations] = useState<
    Record<string, Conversation>
  >({})
  const [savedDraft, setSavedDraft] = useState(() =>
    readSession<WorldDraft | undefined>(storage.drafts, undefined)
  )
  const [worldDraft, setWorldDraft] = useState<WorldDraft>(
    savedDraft ?? emptyDraft
  )
  const [settings, setSettings] = useState(initialSettings)
  const [savedSettings, setSavedSettings] = useState(initialSettings)
  const [notice, setNotice] = useState("")
  const conversation = conversations[world.id] ?? emptyConversation

  useEffect(() => {
    if (!scroll.current?.querySelector(".workbench-entry-body")) scroll.current?.scrollTo(0, 0)
  }, [activeTab])

  useLayoutEffect(() => {
    if (!assistantOpen && returnAssistantFocus.current) {
      returnAssistantFocus.current = false
      assistantToggle.current?.focus()
    }
  }, [assistantOpen])

  function navigate(path: string) {
    setDrawer(null)
    setNotice("")
    if (matchMedia("(max-width: 840px)").matches) {
      setAssistantMode((mode) => (mode === "docked" ? "closed" : mode))
    }
    open(path)
  }

  function closeTab(path: string) {
    if (editors.current.get(path)?.dirty() && !window.confirm("放弃此页签尚未保存的修改？")) return
    close(path)
  }

  async function setWorldDeleted(entry: WorldSummary, isDeleted: boolean) {
    const conversation = chat.draft(entry.id)
    if (isDeleted && (conversation.message.trim() || conversation.search?.trim() || conversation.quotes.length || conversation.pending ||
        openTabs.some(tab => tab.world === entry.id && editors.current.get(viewKey(tab))?.dirty()))) {
      throw new Error("这个世界有未保存内容。请先保存或取消编辑。")
    }
    try {
      const latest = await api.worlds()
      const source = isDeleted ? latest.worlds : latest.deletedWorlds
      const updated = source?.some(world => world.id === entry.id) ? await saveWorkspace({
        operationId: crypto.randomUUID(), baseRevision: latest.revision, worldId: entry.id,
        changes: [{ type: "world.set-deleted", id: entry.id, deleted: isDeleted }],
      }, () => api.worlds()) : latest
      setConfirmed(updated)
      if (isDeleted && current.world === entry.id) navigate(pathFor("", "home"))
    } catch (error) {
      worldList.retry()
      throw new Error(errorText(error))
    }
  }

  function quoteResource(quote: ResourceQuote & { entryId?: string }) {
    chat.addQuote(quote)
    setAssistantMode(mode => mode === "closed" ? "docked" : mode)
  }

  useEffect(() => { setPins([]) }, [current.world])

  function pinEntry(entry: DirectoryEntry) {
    setPins(previous => previous.some(item => item.id === entry.id) ? previous : [...previous, entry])
  }

  function closeAssistant() {
    returnAssistantFocus.current = true
    setAssistantMode("closed")
  }

  function changeConversation(change: (current: Conversation) => Conversation) {
    setConversations((current) => ({
      ...current,
      [world.id]: change(current[world.id] ?? emptyConversation),
    }))
  }

  function addQuote(source: SourceId, text = "") {
    changeConversation((current) =>
      current.quotes.some(
        (quote) => quote.source === source && quote.text === text
      )
        ? current
        : { ...current, quotes: [...current.quotes, { source, text }] }
    )
    setAssistantMode((mode) => (mode === "closed" ? "docked" : mode))
  }

  function finishDraft(id: ArticleId, save: boolean) {
    const before = log.editions[id] ?? articles[id].text
    const after = drafts[id]
    if (save && after !== undefined && before !== after) {
      const updated = {
        editions: { ...log.editions, [id]: after },
        changes: [
          { article: id, before, after, at: new Date().toISOString() },
          ...log.changes,
        ],
      }
      setLog(updated)
      setNotice(
        writeSession(storage.log, updated)
          ? "已保存到此标签页"
          : "已保存到页面关闭前"
      )
    } else if (save) setNotice("正文无变更")
    setDrafts((current) => {
      const updated = { ...current }
      delete updated[id]
      return updated
    })
  }

  function createWorld() {
    const entry = {
      id: crypto.randomUUID(),
      name: worldDraft.name.trim() || "未命名世界",
      notes: worldDraft.notes.trim(),
    }
    const updated = [...worlds, entry]
    setWorlds(updated)
    writeSession(storage.worlds, updated.slice(1))
    setWorldDraft(emptyDraft)
    setSavedDraft(undefined)
    writeSession(storage.drafts, null)
    navigate(pathFor(entry.id, "home"))
  }

  const articleId =
    isSample && area === "wiki" && Object.hasOwn(articles, item)
      ? (item as ArticleId)
      : null
  const sourceId =
    isSample &&
    area === "space" &&
    item !== "overview" &&
    item !== "files" &&
    item !== "checks"
      ? (item as SourceId)
      : null
  const directory = (
    <WorkspaceNavigation
      current={current}
      world={world}
      worlds={worlds}
      expansion={expansion}
      live={!demo}
      favorites={liveWorlds.filter(entry => favorites.includes(entry.id))}
      worldSwitch={demo ? undefined : <WorldSwitch world={world} worlds={list?.worlds ?? []} deletedWorlds={list?.deletedWorlds ?? []}
        onNavigate={navigate} setDeleted={setWorldDeleted} favorite={favorites.includes(world.id)}
        toggleFavorite={() => toggleFavorite(world.id)} />}
      onNavigate={navigate}
      onSearch={() => {
        setDrawer(null)
        setSearchOpen(true)
      }}
    />
  )
  const treeType = directoryFor(current)
  const treeTitle = !demo && area === "settings" ? "设置" : treeType === "wiki" ? "Wiki 目录" : "资料目录"
  const tree = !demo && area === "settings" ? <SettingsDirectory view={current} navigate={navigate} /> : treeType && (
    <DirectoryTree
      key={treeType}
      current={current}
      type={treeType}
      expansion={expansion}
      navigate={navigate}
      liveEntries={demo ? undefined : treeType === "wiki" ? wikiRows(entries, true) : fileEntries}
      status={demo ? undefined : <ReadStatus {...(treeType === "wiki" ? wiki : files)} />}
    />
  )

  return (
    <CollaborationContext.Provider value={collaboration}><TooltipProvider delayDuration={350}>
      <SidebarProvider className="workbench-provider">
        <div
          className="workbench-grid"
          data-assistant={assistantMode}
          data-formal={!demo || undefined}
          data-context={Boolean(tree)}
        >
          <Sidebar
            collapsible="none"
            className="directory-panel"
            role="complementary"
            aria-label="左侧导航"
          >
            {directory}
          </Sidebar>
          {tree && (
            <Sidebar
              collapsible="none"
              className="context-panel"
              role="complementary"
              aria-label="功能目录"
            >
              {tree}
            </Sidebar>
          )}
          <main className="workspace-main">
            <Tabs
              value={activeTab}
              onValueChange={navigate}
              className="workspace-layout"
            >
              <header className="workspace-bar">
                <NavigationSheet
                  open={drawer === "main"}
                  onOpenChange={(open) => setDrawer(open ? "main" : null)}
                  label="展开导航"
                  title="工作台导航"
                  icon={PanelLeft}
                >
                  {directory}
                </NavigationSheet>
                {tree && (
                  <NavigationSheet
                    open={drawer === "tree"}
                    onOpenChange={(open) => setDrawer(open ? "tree" : null)}
                    label={`打开${treeTitle}`}
                    title={treeTitle}
                    icon={ListTree}
                    triggerClassName="context-directory-trigger"
                  >
                    {tree}
                  </NavigationSheet>
                )}
                <OpenTabs
                  tabs={tabs}
                  current={activeTab}
                  select={navigate}
                  close={closeTab}
                  move={move}
                  labelFor={demo ? undefined : (view) => view.area==="history" ? t("history") : view.area==="settings" && view.item==="language" ? t("language") : settingSections.find(([section]) => view.area === "settings" && section === view.item)?.[1] ??
                    (view.area === "wiki" ? wikiEntries : view.area === "space" ? fileEntries : [])
                      .find(row => row.id === view.item)?.title ?? viewTitle(view)}
                />
                <div className="workspace-actions">
                  {!demo && <span className="article-toolbar-slot" ref={setToolbar} />}
                  {currentEntry && <Button size="icon-sm" variant="ghost" aria-label="引用当前条目" title="引用当前条目（已保存版本）"
                    disabled={currentDraft.busy || Boolean(currentDraft.pending || currentDraft.upload) || currentDraft.objectQuotes.length >= 12}
                    onClick={() => {
                      chat.addObjects(currentEntry.worldId, [currentEntry])
                      setAssistantMode(mode => mode === "closed" ? "docked" : mode)
                    }}><Paperclip /></Button>}
                  <span role="status" className="save-notice">
                    {notice}
                  </span>
                  {articleId &&
                    (drafts[articleId] === undefined ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setNotice("")
                          setDrafts({
                            ...drafts,
                            [articleId]:
                              log.editions[articleId] ??
                              articles[articleId].text,
                          })
                        }}
                      >
                        <Pencil />
                        编辑
                      </Button>
                    ) : (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => finishDraft(articleId, false)}
                        >
                          取消
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => finishDraft(articleId, true)}
                        >
                          保存
                        </Button>
                      </>
                    ))}
                  {sourceId && (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="引用当前文件"
                      onClick={() => addQuote(sourceId)}
                    >
                      <Paperclip />
                    </Button>
                  )}
                  {articleId === "clock" && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="更多操作"
                        >
                          <Ellipsis />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onSelect={() => navigate("#space/night")}
                        >
                          打开值夜手记
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  {!assistantOpen && (
                    <Button
                      ref={assistantToggle}
                      variant="outline"
                      size="sm"
                      aria-expanded={false}
                      onClick={() => setAssistantMode("docked")}
                    >
                      <Sparkles />
                      AI
                    </Button>
                  )}
                </div>
              </header>
              {(demo ? tabs : openTabs).map((tab) => {
                const key = viewKey(tab)
                if (!demo && tab.area === "settings") {
                  const active = key === activeTab
                  return <TabsContent forceMount value={key} key={key} hidden={!active}
                    className="workspace-scroll live-tab" ref={active ? scroll : undefined}>
                    <LiveCollaborationSettings section={tab.item as SettingSection} worldId={tab.world} revision={revision}
                      active={active} changed={() => setRevision(value => value + 1)} creationMode={creationMode} setCreationMode={updateCreationMode}
                      ref={handle => { if (handle) editors.current.set(key, handle); else editors.current.delete(key) }} />
                  </TabsContent>
                }
                if (!demo && tab.area === "create") {
                  const archived = list?.deletedWorlds?.find(entry => entry.id === tab.world)
                  const draft = list?.worlds.find(entry => entry.id === tab.world) ?? archived
                  const active = key === activeTab
                  return <TabsContent forceMount value={key} key={key} hidden={!active}
                    className="workspace-scroll live-tab" ref={active ? scroll : undefined}>
                    {tab.world && !draft ? list ? <Page title="找不到这个世界">
                      <Button asChild variant="outline" size="sm"><a href={pathFor("", "home")}>返回所有世界</a></Button>
                    </Page> : <ReadStatus {...worldList} /> :
                      <WorldForm world={draft} list={list} active={active} revision={revision} refresh={setConfirmed}
                        navigate={navigate} section={tab.item} archived={Boolean(archived)} preferredMode={draft?.status === "created" ? "suggest" : creationMode}
                        previewTask={draft ? chat.draft(draft.id).previewTask : undefined}
                        selectedQuotes={draft ? chat.draft(draft.id).quotes : undefined}
                        openAssistant={() => setAssistantMode(value => value === "closed" ? "docked" : value)}
                        ready={Boolean(collaboration.view) && !chat.draft(draft?.id ?? "").busy && !chat.draft(draft?.id ?? "").pending &&
                          !collaboration.view?.tasks.some(task => draft && task.conversation?.worldId === draft.id &&
                            ["queued", "running", "waiting", "blocked"].includes(task.status))}
                        begin={archived ? undefined : (id, name, quotes, modelRevision, mode, bodyEnabled, materials) => {
                          const session = currentConversation(id, chat.draft(id), collaboration.view)
                          setAssistantMode(value => value === "closed" ? "docked" : value)
                          void chat.send(id, name, session, modelRevision, collaboration.act, mode === "full" ? "apply" : mode, {
                            message: "",
                            phase: "foundation", bodyEnabled, materials,
                            quotes,
                            authorizeWorld: mode === "full" ? true : undefined,
                          })
                        }}
                        ref={handle => { if (handle) editors.current.set(key, handle); else editors.current.delete(key) }} />}
                  </TabsContent>
                }
                if (!demo && isLiveWorldTab(tab)) return <LiveWorldTab key={key} view={tab} files={tab.world === current.world ? files.data?.files : undefined}
                  world={worlds.find(candidate => candidate.id === tab.world) ?? emptyWorld}
                  active={key === activeTab} revision={revision} entries={tab.world === current.world ? entries : []} toolbar={toolbar} scroll={scroll}
                  editorRef={handle => { if (handle) editors.current.set(key, handle); else editors.current.delete(key) }}
                  navigate={navigate} quote={quoteResource} quoteObjects={entries => {
                    chat.addObjects(tab.world, entries)
                    setAssistantMode(mode => mode === "closed" ? "docked" : mode)
                  }} pin={pinEntry} />
                return key === activeTab ? null : (
                  <TabsContent key={key} value={key} />
                )
              })}
              {!demo && deleted && <div className="px-4 py-2 text-sm" role="status">
                此世界已删除。可以在世界菜单的「管理世界」中恢复。
              </div>}
              {(demo || !isLiveWorldTab(current) && area !== "create" && area !== "settings") && <TabsContent
                className={demo ? "workspace-scroll" : "workspace-scroll live-tab"}
                value={activeTab}
                ref={scroll}
              >
                {area === "home" &&
                  (!demo && item === "drafts" ? draftsLanding : !demo && !world.id ? worldLanding : item === "drafts" ? (
                    <DraftsIndex world={world} draft={savedDraft} />
                  ) : (
                    <HomeDashboard
                      world={displayedWorld}
                      changes={log.changes}
                      draft={savedDraft}
                      live={demo ? undefined : {
                        wikiCount: wikiEntries.length, fileCount: fileEntries.length,
                        tasks: worldTasks.length,
                        task: lastTask && <ResourceRow href={pathFor(world.id, "tasks", lastTask.id)} title={lastTask.title} description={statuses[lastTask.status]} />,
                        blueprint: <div className="mt-4">
                          <ReadStatus {...blueprint} />
                          <Button asChild variant="outline" size="sm"><a href={pathFor(world.id, "create")}>编辑世界蓝图</a></Button>
                        </div>,
                        recent: (wikiEntries.length || fileEntries.length || wiki.error || files.error || wiki.loading || files.loading) ? <>
                          <ReadStatus {...wiki} /><ReadStatus {...files} />
                          {wikiEntries.slice(0, 3).map(row => <ResourceRow key={row.id} href={pathFor(world.id, "wiki", row.id)} title={row.title} description="Wiki" />)}
                          {fileEntries.slice(0, 3).map(row => <ResourceRow key={row.id} href={pathFor(world.id, "space", row.id)} title={row.title} description="资料" file />)}
                        </> : undefined,
                      }}
                    />
                  ))}
                {area === "tasks" && (demo ? <TaskQueue isSample={isSample} /> : <LiveTasks worldId={current.world} selected={item} />)}
                {area === "history" && (
                  <ChangeHistory changes={isSample ? log.changes : []} />
                )}
                {area === "wiki" &&
                  (!demo ? worldLanding :
                  articleId ? (
                    <ReadingPage
                      id={articleId}
                      text={log.editions[articleId] ?? articles[articleId].text}
                      draft={drafts[articleId]}
                      setDraft={(text) =>
                        setDrafts({ ...drafts, [articleId]: text })
                      }
                    />
                  ) : item === "overview" ? (
                    <WorldOverview world={world} />
                  ) : item === "timeline" ? (
                    <TimelinePage />
                  ) : (
                    <WikiIndex isSample={isSample} />
                  ))}
                {area === "space" &&
                  (!demo ? worldLanding :
                  sourceId ? (
                    <SelectedSource
                      key={sourceId}
                      id={sourceId}
                      addQuote={addQuote}
                    />
                  ) : item === "overview" ? (
                    <SpaceOverview world={world} />
                  ) : item === "checks" ? (
                    <ChecksPage isSample={isSample} />
                  ) : (
                    <SourcesIndex isSample={isSample} />
                  ))}
                {area === "create" && (
                  <DraftPage
                    section={item}
                    draft={worldDraft}
                    change={setWorldDraft}
                    returnToDraft={pathFor(world.id, "create")}
                    create={createWorld}
                    save={() => {
                      setSavedDraft(worldDraft)
                      writeSession(storage.drafts, worldDraft)
                      navigate(pathFor(world.id, "home", "drafts"))
                    }}
                  />
                )}
                {area === "settings" && (
                  <SettingsPage
                    values={settings}
                    change={(value) => {
                      setSettings(value)
                      setNotice("")
                    }}
                    save={() => {
                      setSavedSettings(settings)
                      setNotice("演示设置已保存")
                    }}
                    reset={() => {
                      setSettings(savedSettings)
                      setNotice("")
                    }}
                  />
                )}
              </TabsContent>}
            </Tabs>
          </main>
          {assistantOpen && !demo && <RevisionContext.Provider value={{
            dirty: id => Boolean(editors.current.get(pathFor(current.world, "wiki", id))?.dirty()),
            rework: (message, kind = "body") => {
              const draft = chat.draft(current.world)
              if (message.length > 4000) throw new Error("返工内容超过 4000 字，请缩短意见或减少选择。")
              if (draft.busy || draft.pending || draft.upload || draft.revisionDraft !== undefined || draft.search !== undefined)
                throw new Error("请先处理当前发送、搜索或返工草稿。")
              chat.edit(current.world, { revisionDraft: message, revisionKind: kind, error: "" })
            },
          }}><LiveAssistantDock pickingFiles={setPickingFiles}
            worldName={currentSummary?.name ?? ""}
            attachFiles={(limit, selected) => { if (currentSummary) void chat.attachFiles(currentSummary.id, limit, selected) }}
            worldId={currentSummary?.id ?? ""} revision={revision} navigate={navigate}
            worldAgent={currentSummary?.status === "created" && Boolean(collaboration.view?.worldAgentEnabled)}
            floating={assistantMode === "floating"}
            toggleFloating={() => setAssistantMode(assistantMode === "floating" ? "docked" : "floating")}
            close={closeAssistant} draft={chat.draft(current.world)}
            edit={change => chat.edit(current.world, change)}
            send={(session, modelRevision, mode, turn) => {
              if (!currentSummary) return
              if (area === "create" && editors.current.get(activeTab)?.dirty()) {
                chat.edit(currentSummary.id, { error: "中央草案有未保存的修改。请先保存，再继续这轮构思。" })
                return
              }
              void chat.send(currentSummary.id, currentSummary.name, session, modelRevision, collaboration.act, mode, turn,
                currentSummary.status === "created" && !turn && Boolean(collaboration.view?.worldAgentEnabled))
            }}
            removeQuote={quote => chat.removeQuote(current.world, quote)}
            openFile={quote => navigate(quote.entryId ? pathFor(quote.worldId, "wiki", quote.entryId) : pathFor(quote.worldId, "space", quote.resourceId, quote.version,
              quote.start !== undefined && quote.end !== undefined ? { start: quote.start, end: quote.end } : undefined))}
            entries={entries} files={files.data?.files ?? emptyFiles} quoteFile={quoteResource}
          /></RevisionContext.Provider>}
          {assistantOpen && demo && (
            <AssistantDock
              key={world.id}
              isSample={isSample}
              floating={assistantMode === "floating"}
              toggleFloating={() =>
                setAssistantMode(
                  assistantMode === "floating" ? "docked" : "floating"
                )
              }
              close={closeAssistant}
              message={conversation.message}
              changeMessage={(message) =>
                changeConversation((current) => ({ ...current, message }))
              }
              quotes={conversation.quotes}
              quoteFile={addQuote}
              removeQuote={(quote) =>
                changeConversation((current) => ({
                  ...current,
                  quotes: current.quotes.filter((entry) => entry !== quote),
                }))
              }
              openFile={() => navigate("#space/night")}
            />
          )}
          <WorkspaceSearch
            open={searchOpen}
            onClose={() => setSearchOpen(false)}
            world={world}
            navigate={navigate}
            formal={!demo}
            aiSearch={collaboration.view?.worldAgentEnabled && currentSummary?.status === "created" ? query => {
              const draft = chat.draft(currentSummary.id)
              chat.edit(currentSummary.id, { search: [draft.search, query].filter(Boolean).join("\n"), error: "" })
              setAssistantMode(mode => mode === "closed" ? "docked" : mode)
            } : undefined}
            searchDraft={currentDraft}
            quote={collaboration.view?.worldAgentEnabled && currentSummary?.status === "created" ? match => {
              if (match.kind === "entry") {
                const entry = entries.find(item => item.id === match.id)
                if (!entry) return
                chat.addObjects(currentSummary.id, [entry])
                setAssistantMode(mode => mode === "closed" ? "docked" : mode)
              } else {
                const file = files.data?.files.find(item => item.id === match.id)
                if (file || match.version) quoteResource({worldId:currentSummary.id, resourceId:match.id,version:match.version??file!.version,path:match.title,text:'',start:match.start,end:match.end})
              }
            } : undefined}
          />
          {!demo && current.world && pins.length > 0 && createPortal(
            <div className="wiki-previews" aria-label="固定的 Wiki 预览">
              <WikiPreviewLoader.Provider value={async id => {
                const owner = [...entries, ...pins].find(entry => entry.id === id)?.worldId ?? current.world
                return entryNotes(await api.entry(owner, id))
              }}>
                {pins.filter(entry => entry.worldId === current.world).map((entry, index) => <WikiPreviewCard key={entry.id}
                  id={entry.id} index={index} state={workspaceState({
                    object: { id: "", worldId: current.world, fields: {} }, linked: [], revision: 0,
                    definitions: emptyState.definitions, resources: [], versions: [],
                  }, [...entries, ...pins])}
                  onOpen={id => navigate(pathFor(entries.find(item => item.id === id)?.worldId ?? entry.worldId, "wiki", id))}
                  onClose={() => setPins(previous => previous.filter(item => item.id !== entry.id))} />)}
              </WikiPreviewLoader.Provider>
            </div>, document.body
          )}
        </div>
      </SidebarProvider>
    </TooltipProvider></CollaborationContext.Provider>
  )
}
