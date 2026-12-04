import { ListTree, PanelLeft, Sparkles } from "lucide-react"
import { NavigationSheet } from "./mage-tower/components/navigation-sheet"
import { OpenTabs } from "./mage-tower/components/open-tabs"
import { Button } from "./mage-tower/components/ui/button"
import { Sidebar, SidebarProvider } from "./mage-tower/components/ui/sidebar"
import { Tabs } from "./mage-tower/components/ui/tabs"
import { TooltipProvider } from "./mage-tower/components/ui/tooltip"
import { CollaborationContext } from "./mage-tower/hooks/use-collaboration"
import { useLiveWorkspace } from "./useLiveWorkspace"

export default function App() {
  const {
    collaboration, navigation: directory, directory: tree, treeTitle, drawer, setDrawer, tabs, activeTab, navigate,
    followLink, close, move, label, handles, assistant: assistantMode, assistantToggle, setAssistant: setAssistantMode,
    setArticleActions, updateAvailable, panes, assistantPanel, overlays,
  } = useLiveWorkspace()
  const assistantOpen = assistantMode !== "closed"

  return (
    <CollaborationContext.Provider value={collaboration}>
    <TooltipProvider delayDuration={350}>
      <SidebarProvider className="workbench-provider">
        <div
          className="workbench-grid"
          data-assistant={assistantMode}
          onClick={followLink}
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
                  close={key => {
                    if (!handles.current[key]?.dirty() || window.confirm("关闭此页签会放弃尚未保存的内容。确定关闭吗？")) close(key)
                  }}
                  labelFor={label}
                  move={move}
                />
                <div className="workspace-actions">
                  <div className="article-toolbar-slot" ref={setArticleActions} />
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
              {updateAvailable && (
                <div className="workspace-update" role="status">
                  <span>页面已有新版本。请先保存草稿，再刷新。</span>
                  <Button size="sm" variant="outline" onClick={() => location.reload()}>刷新使用新版</Button>
                </div>
              )}
              {panes}
            </Tabs>
          </main>
          {assistantPanel}
          {overlays}
        </div>
      </SidebarProvider>
    </TooltipProvider>
    </CollaborationContext.Provider>
  )
}
