import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  Ellipsis,
  ListTree,
  PanelLeft,
  Pencil,
  Paperclip,
  Sparkles,
} from "lucide-react"
import { AssistantDock, type Quote } from "@/components/assistant-dock"
import { ReadingPage, SelectedSource } from "@/components/article-view"
import { DirectoryTree } from "@/components/directory-tree"
import { fileLabel, ReadStatus, wikiRows } from "@/components/live-workspace"
import { isLiveWorldTab, LiveWorldTab } from "@/components/live-world-tabs"
import type { ResourceQuote } from "@/components/live-space"
import type { DirtyHandle } from "@/hooks/useDirtyGuard"
import { api, WORKSPACE_CHANGED } from "@/api"
import { useWorkspaceRead } from "@/workspace-data"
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
  viewTitle,
  writeSession,
  type ArticleId,
  type Change,
  type SourceId,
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

export default function App() {
  const [demoWorlds, setWorlds] = useState(() => [
    sampleWorld,
    ...readSession<World[]>(storage.worlds, []),
  ])
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (demo) return
    const changed = () => setRevision(value => value + 1)
    window.addEventListener(WORKSPACE_CHANGED, changed)
    return () => window.removeEventListener(WORKSPACE_CHANGED, changed)
  }, [])
  const worldList = useWorkspaceRead(demo ? "" : "worlds", api.worlds, true, revision)
  const liveWorlds = useMemo(() => (worldList.data?.worlds ?? [])
    .filter(world => world.status === "created")
    .map(world => ({ id: world.id, name: world.name, notes: "" })), [worldList.data])
  const worlds = demo ? demoWorlds : liveWorlds
  const { current, tabs, openTabs, open, close, move, expansion } = useWorkbenchNavigation(worlds, demo)
  const { area, item } = current
  const world =
    worlds.find((entry) => entry.id === current.world) ?? (demo ? sampleWorld : emptyWorld)
  const wiki = useWorkspaceRead(demo ? "" : current.world, () => api.directory(current.world), true, revision)
  const files = useWorkspaceRead(demo ? "" : current.world, () => api.files(current.world), true, revision)
  const entries = wiki.data?.entries ?? []
  const wikiEntries = wikiRows(entries)
  const fileEntries = files.data?.files.map(file => ({ id: file.id, ...fileLabel(file.path) })) ?? []
  const worldLanding = <Page title="我的世界">
    <ReadStatus {...worldList} />
    {worlds.map(entry => <ResourceRow key={entry.id} href={pathFor(entry.id, "home")} title={entry.name} />)}
    {worldList.data && worlds.length === 0 && <p className="panel-empty">还没有世界。</p>}
    <Button size="sm" asChild><a href={pathFor("", "create")}>创建世界</a></Button>
  </Page>
  const isSample = world.id === sampleWorld.id
  const activeTab = viewKey(current)
  const [toolbar, setToolbar] = useState<HTMLSpanElement | null>(null)
  const editors = useRef(new Map<string, DirtyHandle>())
  const [resourceQuotes, setResourceQuotes] = useState<ResourceQuote[]>([])
  const scroll = useRef<HTMLDivElement>(null)
  const assistantToggle = useRef<HTMLButtonElement>(null)
  const returnAssistantFocus = useRef(false)
  const [drawer, setDrawer] = useState<"main" | "tree" | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [assistantMode, setAssistantMode] = useState<
    "closed" | "docked" | "floating"
  >("closed")
  const assistantOpen = assistantMode !== "closed"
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
    scroll.current?.scrollTo(0, 0)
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

  function quoteResource(quote: ResourceQuote) {
    setResourceQuotes(list => list.some(item => item.resourceId === quote.resourceId && item.version === quote.version && item.start === quote.start && item.end === quote.end)
      ? list : [...list, quote])
    setAssistantMode(mode => mode === "closed" ? "docked" : mode)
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
      onNavigate={navigate}
      onSearch={() => {
        setDrawer(null)
        setSearchOpen(true)
      }}
    />
  )
  const treeType = directoryFor(current)
  const treeTitle = treeType === "wiki" ? "Wiki 目录" : "资料目录"
  const tree = treeType && (
    <DirectoryTree
      key={treeType}
      current={current}
      type={treeType}
      expansion={expansion}
      navigate={navigate}
      liveEntries={demo ? undefined : treeType === "wiki" ? wikiEntries : fileEntries}
      status={demo ? undefined : <ReadStatus {...(treeType === "wiki" ? wiki : files)} />}
    />
  )

  return (
    <TooltipProvider delayDuration={350}>
      <SidebarProvider className="workbench-provider">
        <div
          className="workbench-grid"
          data-assistant={assistantMode}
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
                  labelFor={demo ? undefined : (view) => (view.area === "wiki" ? wikiEntries : view.area === "space" ? fileEntries : [])
                    .find(row => row.id === view.item)?.title ?? viewTitle(view)}
                />
                <div className="workspace-actions">
                  {!demo && <span className="article-toolbar-slot" ref={setToolbar} />}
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
                if (!demo && isLiveWorldTab(tab)) return <LiveWorldTab key={key} view={tab}
                  world={worlds.find(candidate => candidate.id === tab.world) ?? emptyWorld}
                  active={key === activeTab} revision={revision} entries={tab.world === current.world ? entries : []} toolbar={toolbar} scroll={scroll}
                  editorRef={handle => { if (handle) editors.current.set(key, handle); else editors.current.delete(key) }}
                  navigate={navigate} quote={quoteResource} />
                return key === activeTab ? null : (
                  <TabsContent key={key} value={key} />
                )
              })}
              {(demo || !isLiveWorldTab(current)) && <TabsContent
                className="workspace-scroll"
                value={activeTab}
                ref={scroll}
              >
                {area === "home" &&
                  (!demo && !world.id ? worldLanding : item === "drafts" ? (
                    <DraftsIndex world={world} draft={savedDraft} />
                  ) : (
                    <HomeDashboard
                      world={world}
                      changes={log.changes}
                      draft={savedDraft}
                      live={demo ? undefined : {
                        wikiCount: wikiEntries.length, fileCount: fileEntries.length,
                        recent: (wikiEntries.length || fileEntries.length || wiki.error || files.error || wiki.loading || files.loading) ? <>
                          <ReadStatus {...wiki} /><ReadStatus {...files} />
                          {wikiEntries.slice(0, 3).map(row => <ResourceRow key={row.id} href={pathFor(world.id, "wiki", row.id)} title={row.title} description="Wiki" />)}
                          {fileEntries.slice(0, 3).map(row => <ResourceRow key={row.id} href={pathFor(world.id, "space", row.id)} title={row.title} description="资料" file />)}
                        </> : undefined,
                      }}
                    />
                  ))}
                {area === "tasks" && <TaskQueue isSample={isSample} />}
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
                {area === "create" && (!demo ? <Page title="创建世界"><p>创建流程尚未接通。</p></Page> :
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
          {assistantOpen && (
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
          />
        </div>
      </SidebarProvider>
    </TooltipProvider>
  )
}
