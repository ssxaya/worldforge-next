import type { ReactNode } from "react"
import { BookOpen, Cable, ChevronRight, FileText, Folder, Shield, SlidersHorizontal } from "lucide-react"
import type { DirectoryEntry } from "../../../../contracts/workspace-read"
import type { Resource } from "../../../../contracts/workspace"
import { pathFor, settingSections, type View } from "../world"
import type { NavigationExpansion } from "../hooks/use-workbench-navigation"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible"
import {
  SidebarContent, SidebarHeader, SidebarMenu, SidebarMenuAction, SidebarMenuButton,
  SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem,
} from "./ui/sidebar"

type Node = { id: string; title: string; href?: string; hint?: string; children?: Node[] }
type TreeType = "wiki" | "space" | "settings"

function wikiNodes(worldId: string, entries: DirectoryEntry[]) {
  const visible = entries.filter(entry => entry.kind !== "world")
  const folders = new Set(visible.filter(entry => entry.folder).map(entry => entry.id))
  const byParent = new Map<string, DirectoryEntry[]>()
  for (const entry of visible) {
    const parents = entry.locations.filter(parent => folders.has(parent))
    for (const parent of parents.length ? parents : [""]) {
      const siblings = byParent.get(parent)
      if (siblings) siblings.push(entry)
      else byParent.set(parent, [entry])
    }
  }
  const reached = new Set<string>()
  function branch(entries: DirectoryEntry[], path: ReadonlySet<string>): Node[] {
    return entries.filter(entry => !path.has(entry.id)).map(entry => {
      reached.add(entry.id)
      return {
        id: entry.id, title: entry.title, href: pathFor(worldId, "wiki", entry.id),
        children: entry.folder ? branch(byParent.get(entry.id) ?? [], new Set([...path, entry.id])) : undefined,
      }
    })
  }
  const roots = branch(byParent.get("") ?? [], new Set())
  const others = branch(visible.filter(entry => !reached.has(entry.id)), new Set())
  if (others.length) roots.push({ id: "other-entries", title: "其他位置", children: others })
  return roots
}

function fileNodes(worldId: string, files: Resource[]) {
  const roots: Node[] = []
  const folders = new Map<string, Node[]>()
  for (const file of files) {
    const parts = file.path.split("/")
    const title = parts.pop() ?? file.path
    let nodes = roots
    let path = ""
    for (const part of parts) {
      path += "/" + part
      let children = folders.get(path)
      if (!children) {
        children = []
        folders.set(path, children)
        nodes.push({ id: path, title: part, hint: path.slice(1), children })
      }
      nodes = children
    }
    nodes.push({ id: file.id, title, hint: file.path, href: pathFor(worldId, "space", file.id) })
  }
  return roots
}

const settingIcons = { collaboration: SlidersHorizontal, model: Cable, protection: Shield }

export function DirectoryTree({ current, type, title, navigate, expansion, entries, files, status }: {
  current: View; type: TreeType; title: string; navigate(href: string): void; expansion: NavigationExpansion;
  entries: DirectoryEntry[]; files: Resource[]; status?: ReactNode;
}) {
  const wiki = type === "wiki"
  const Icon = wiki ? BookOpen : FileText
  const top = wiki ? "index" : "files"
  const roots = type === "settings" ? [] : wiki ? wikiNodes(current.world, entries) : fileNodes(current.world, files)
  const link = (href: string, id: string, title: string, glyph: ReactNode, hint?: string) => (
    <a href={href} title={hint ?? title} aria-current={current.item === id ? "page" : undefined}
      onClick={event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(href)
      }}>
      {glyph}<span>{title}</span>
    </a>
  )

  function drawBranch(nodes: Node[], nested = false): ReactNode {
    if (type === "settings") return null
    const Row = nested ? SidebarMenuSubItem : SidebarMenuItem
    const RowButton = nested ? SidebarMenuSubButton : SidebarMenuButton
    return nodes.map(node => {
      const active = node.id === current.item
      if (!node.children) return (
        <Row key={node.id}>
          <RowButton asChild isActive={active}>{link(node.href!, node.id, node.title, <Icon />, node.hint)}</RowButton>
        </Row>
      )
      const group = "folder:" + node.id
      return (
        <Collapsible key={node.id} open={expansion.isOpen(type, group, true)}
          onOpenChange={open => expansion.setOpen(type, open, group)} asChild>
          <Row className={node.href ? "function-menu" : undefined}>
            {node.href ? <>
              <RowButton asChild isActive={active}>{link(node.href, node.id, node.title, <Folder />)}</RowButton>
              <CollapsibleTrigger asChild>
                <SidebarMenuAction className="function-toggle" aria-label={`展开或收起 ${node.title}`}><ChevronRight /></SidebarMenuAction>
              </CollapsibleTrigger>
            </> : <CollapsibleTrigger asChild>
              <RowButton asChild className="folder-toggle" title={node.hint}>
                <button type="button"><Folder /><span>{node.title}</span><ChevronRight className="fold-arrow" /></button>
              </RowButton>
            </CollapsibleTrigger>}
            <CollapsibleContent><SidebarMenuSub>{drawBranch(node.children, true)}</SidebarMenuSub></CollapsibleContent>
          </Row>
        </Collapsible>
      )
    })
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
        {type === "settings" ? <SidebarMenu aria-label="设置分类">
          {settingSections.map(([id, name]) => {
            const SettingIcon = settingIcons[id]
            return <SidebarMenuItem key={id}><SidebarMenuButton asChild isActive={current.item === id}>
              {link(pathFor(current.world, type, id), id, name, <SettingIcon />)}
            </SidebarMenuButton></SidebarMenuItem>
          })}
        </SidebarMenu> : <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild isActive={current.item === top}>
              {link(pathFor(current.world, type, top), top, wiki ? "全部条目" : "全部资料", <Icon />)}
            </SidebarMenuButton>
          </SidebarMenuItem>
          {drawBranch(roots)}
        </SidebarMenu>}
      </SidebarContent>
    </>
  )
}
