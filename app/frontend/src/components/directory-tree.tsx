import { FileTree } from './file-tree'
import type { MouseEvent, ReactNode } from "react"
import { BookOpen, ChevronRight, FileText, Folder } from "lucide-react"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  SidebarContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar"
import type { NavigationExpansion } from "@/hooks/use-workbench-navigation"
import {
  articleIds,
  articles,
  pathFor,
  sampleWorld,
  sourceIds,
  sources,
  type View,
} from "@/world"

const treeEntries = {
  wiki: articleIds.map((id) => ({
    id,
    title: articles[id].name,
    group: articles[id].section,
  })),
  space: sourceIds.map((id) => ({
    id,
    title: sources[id].name,
    group: sources[id].folder,
  })),
}

export function DirectoryTree({
  current,
  type,
  navigate,
  expansion,
  liveEntries,
  status,
}: {
  current: View
  type: "wiki" | "space"
  navigate: (href: string) => void
  expansion: NavigationExpansion
  liveEntries?: { id: string; title: string; group: string }[]
  status?: ReactNode
}) {
  const wiki = type === "wiki"
  const title = wiki ? "Wiki 目录" : "资料目录"
  const Icon = wiki ? BookOpen : FileText
  const entries = liveEntries ?? (current.world === sampleWorld.id ? treeEntries[type] : [])
  const groups = [...new Set(entries.map((entry) => entry.group))]
  const top = wiki ? "index" : "files"
  const link = (id: string) => pathFor(current.world, type, id)
  const choose = (event: MouseEvent<HTMLAnchorElement>, id: string) => {
    event.preventDefault()
    navigate(link(id))
  }

  return (
    <>
      <SidebarHeader className="tree-header">
        <h2>{title}</h2>
      </SidebarHeader>
      <SidebarContent
        className="navigation-scroll tree-scroll"
        role="navigation"
        aria-label={title}
      >
        {status}
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild isActive={current.item === top}>
              <a
                href={link(top)}
                aria-current={current.item === top ? "page" : undefined}
                onClick={(event) => choose(event, top)}
              >
                <Icon />
                <span>{wiki ? "全部条目" : "全部资料"}</span>
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
          {!wiki && liveEntries ? <li className="space-folders">
            <FileTree key={current.world} label="资料文件夹" items={entries}
              expansion={{ open: key => expansion.isOpen('space', key, true), toggle: (key, value) => expansion.setOpen('space', value, key) }} path={entry => entry.group + '/' + entry.title}
              render={entry => <SidebarMenuButton asChild isActive={current.item === entry.id}>
                <a href={link(entry.id)} title={entry.group + '/' + entry.title}
                  aria-current={current.item === entry.id ? 'page' : undefined} onClick={event => choose(event, entry.id)}>
                  <Icon /><span>{entry.title}</span>
                </a>
              </SidebarMenuButton>} />
          </li> : groups.map((group, index) => {
            const children = entries.filter((entry) => entry.group === group)
            return (
              <Collapsible
                key={group}
                open={expansion.isOpen(type, group, index === 0 || (liveEntries !== undefined && children.some(entry => entry.id === current.item)))}
                onOpenChange={(open) => expansion.setOpen(type, open, group)}
                asChild
              >
                <SidebarMenuItem>
                  <CollapsibleTrigger asChild>
                    <SidebarMenuButton className="folder-toggle">
                      <Folder />
                      <span>{group}</span>
                      <ChevronRight className="fold-arrow" />
                    </SidebarMenuButton>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <SidebarMenuSub>
                      {children.map((entry) => (
                        <SidebarMenuSubItem key={entry.id}>
                          <SidebarMenuSubButton
                            asChild
                            isActive={current.item === entry.id}
                          >
                            <a
                              href={link(entry.id)}
                              title={entry.title}
                              aria-current={
                                current.item === entry.id ? "page" : undefined
                              }
                              onClick={(event) => choose(event, entry.id)}
                            >
                              <Icon />
                              <span>{entry.title}</span>
                            </a>
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      ))}
                    </SidebarMenuSub>
                  </CollapsibleContent>
                </SidebarMenuItem>
              </Collapsible>
            )
          })}
        </SidebarMenu>
        {!status && entries.length === 0 && (
          <p className="px-2 pt-2 text-xs text-muted-foreground">
            {wiki ? "暂无条目。" : "暂无资料。"}
          </p>
        )}
      </SidebarContent>
    </>
  )
}
