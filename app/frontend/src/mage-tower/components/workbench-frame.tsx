import type { MouseEventHandler, ReactNode, Ref } from "react"
import { ListTree, PanelLeft, Sparkles } from "lucide-react"
import { NavigationSheet } from "./navigation-sheet"
import { OpenTabs } from "./open-tabs"
import { Button } from "./ui/button"
import { Sidebar, SidebarProvider } from "./ui/sidebar"
import { Tabs } from "./ui/tabs"
import { TooltipProvider } from "./ui/tooltip"
import type { View } from "../world"

type Props = {
  directory: ReactNode
  tree: ReactNode
  treeTitle: string
  drawer: "main" | "tree" | null
  setDrawer(value: Props["drawer"]): void
  tabs: View[]
  activeTab: string
  navigate(path: string): void
  close(path: string): void
  move(path: string, before: string | null): void
  labelFor(view: View): string
  assistantMode: "closed" | "docked" | "floating"
  assistantToggle: Ref<HTMLButtonElement>
  openAssistant(): void
  assistant: ReactNode
  toolbar: ReactNode
  notice?: ReactNode
  overlays: ReactNode
  followLink: MouseEventHandler<HTMLDivElement>
  children: ReactNode
}

export function WorkbenchFrame({
  directory, tree, treeTitle, drawer, setDrawer, tabs, activeTab, navigate,
  close, move, labelFor, assistantMode, assistantToggle, openAssistant,
  assistant, toolbar, notice, overlays, followLink, children,
}: Props) {
  const assistantOpen = assistantMode !== "closed"

  return (
    <TooltipProvider delayDuration={350}>
      <SidebarProvider className="workbench-provider">
        <div
          className="workbench-grid"
          data-assistant={assistantMode}
          data-context={Boolean(tree)}
          onClick={followLink}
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
                  close={close}
                  move={move}
                  labelFor={labelFor}
                />
                <div className="workspace-actions">
                  {toolbar}
                  {!assistantOpen && (
                    <Button
                      ref={assistantToggle}
                      variant="outline"
                      size="sm"
                      aria-expanded={false}
                      onClick={openAssistant}
                    >
                      <Sparkles />
                      AI
                    </Button>
                  )}
                </div>
              </header>
              {notice}
              {children}
            </Tabs>
          </main>
          {assistant}
          {overlays}
        </div>
      </SidebarProvider>
    </TooltipProvider>
  )
}
