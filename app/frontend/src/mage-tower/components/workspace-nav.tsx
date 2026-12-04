import { useLayoutEffect, useRef, type ReactNode } from "react"
import {
  BookOpen,
  ChevronRight,
  ClipboardList,
  Clock3,
  FileText,
  Folder,
  Globe2,
  History,
  House,
  ListChecks,
  Search,
  Settings,
  SquarePen,
  Star,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/mage-tower/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/mage-tower/components/ui/collapsible"
import type { WorldSummary } from "../../../../contracts/workspace-read.ts"
import { WorldSwitch } from "./world-switch.tsx"
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/mage-tower/components/ui/sidebar"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/mage-tower/components/ui/tooltip"
import type { NavigationExpansion } from "@/mage-tower/hooks/use-workbench-navigation"
import { pathFor, type View, type World } from "@/mage-tower/world"

type NavProps = {
  current: View
  world: World
  worlds: WorldSummary[]
  deletedWorlds: WorldSummary[]
  setDeleted(world: WorldSummary, deleted: boolean): Promise<void>
  favorites: string[]
  toggleFavorite(worldId: string): void
  onNavigate: (path: string) => void
  onSearch: () => void
  expansion: NavigationExpansion
}

function FunctionMenu({
  label,
  icon: Icon,
  current,
  open,
  setOpen,
  href,
  navigate,
  children,
}: {
  label: string
  icon: LucideIcon
  current: boolean
  open: boolean
  setOpen: (open: boolean) => void
  href: string
  navigate: (href: string) => void
  children: ReactNode
}) {
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <SidebarMenuItem className="function-menu">
        <SidebarMenuButton asChild isActive={current}>
          <a
            href={href}
            aria-current={current ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault()
              setOpen(true)
              navigate(href)
            }}
          >
            <Icon />
            <span>{label}</span>
          </a>
        </SidebarMenuButton>
        <CollapsibleTrigger asChild>
          <SidebarMenuAction
            className="function-toggle"
            aria-label={open ? `收起${label}功能` : `展开${label}功能`}
          >
            <ChevronRight />
          </SidebarMenuAction>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <SidebarMenuSub className="function-items">{children}</SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  )
}

export function WorkspaceNavigation({
  current,
  world,
  worlds,
  deletedWorlds,
  setDeleted,
  favorites,
  toggleFavorite,
  onNavigate,
  onSearch,
  expansion,
}: NavProps) {
  const addedFavorite = useRef<string | null>(null)
  const favoriteLink = useRef<HTMLAnchorElement>(null)
  useLayoutEffect(() => {
    if (addedFavorite.current === world.id && favorites.includes(world.id)) {
      addedFavorite.current = null
      favoriteLink.current?.focus()
    }
  }, [favorites, world.id])
  const href = (area: View["area"], item?: string) =>
    pathFor(world.id, area, item)
  const selected = (path: string) => path === href(current.area, current.item)
  const row = (label: string, Icon: LucideIcon, path: string) => (
    <SidebarMenuItem key={path}>
      <SidebarMenuButton asChild isActive={selected(path)}>
        <a
          href={path}
          aria-current={selected(path) ? "page" : undefined}
          onClick={(event) => {
            event.preventDefault()
            onNavigate(path)
          }}
        >
          <Icon />
          <span>{label}</span>
        </a>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
  const subRow = (
    label: string,
    Icon: LucideIcon,
    path: string,
    active = selected(path)
  ) => (
    <SidebarMenuSubItem key={path}>
      <SidebarMenuSubButton asChild isActive={active}>
        <a
          href={path}
          aria-current={active ? "page" : undefined}
          onClick={(event) => {
            event.preventDefault()
            onNavigate(path)
          }}
        >
          <Icon />
          <span>{label}</span>
        </a>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  )

  return (
    <>
      <SidebarHeader className="world-header">
        <WorldSwitch world={world} worlds={worlds} deletedWorlds={deletedWorlds} onNavigate={onNavigate} setDeleted={setDeleted}
          favorite={favorites.includes(world.id)} toggleFavorite={() => toggleFavorite(world.id)} />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="搜索"
              onClick={onSearch}
            >
              <Search />
            </Button>
          </TooltipTrigger>
          <TooltipContent>搜索</TooltipContent>
        </Tooltip>
      </SidebarHeader>
      <SidebarContent
        className="navigation-scroll"
        role="navigation"
        aria-label="工作台导航"
      >
        <SidebarGroup aria-label="快捷入口">
          <SidebarMenu>
            {row("主页", House, href("home"))}
            {row("任务", ClipboardList, href("tasks"))}
            {world.id && row("修改历史", History, href("history"))}
          </SidebarMenu>
        </SidebarGroup>
        {world.id && <SidebarGroup>
          <SidebarGroupLabel>工作区</SidebarGroupLabel>
          <SidebarMenu>
            <FunctionMenu
              label="世界"
              icon={Globe2}
              current={selected(href("wiki"))}
              open={expansion.isOpen("wiki", undefined, true)}
              setOpen={(open) => expansion.setOpen("wiki", open)}
              href={href("wiki")}
              navigate={onNavigate}
            >
              {subRow(
                "Wiki",
                BookOpen,
                href("wiki", "index"),
                current.area === "wiki" &&
                  current.item !== "overview" &&
                  current.item !== "timeline"
              )}
              {subRow("时间线", Clock3, href("wiki", "timeline"))}
            </FunctionMenu>
            <FunctionMenu
              label="空间"
              icon={Folder}
              current={selected(href("space"))}
              open={expansion.isOpen("space")}
              setOpen={(open) => expansion.setOpen("space", open)}
              href={href("space")}
              navigate={onNavigate}
            >
              {subRow(
                "资料",
                FileText,
                href("space", "files"),
                current.area === "space" &&
                  current.item !== "overview" &&
                  current.item !== "checks"
              )}
              {subRow("检查", ListChecks, href("space", "checks"))}
            </FunctionMenu>
          </SidebarMenu>
        </SidebarGroup>}
        <SidebarGroup>
          <SidebarGroupLabel>收藏</SidebarGroupLabel>
          <SidebarMenu>
            {worlds.filter(entry => favorites.includes(entry.id)).map(entry => (
              <SidebarMenuItem key={entry.id}>
                <SidebarMenuButton asChild>
                  <a ref={entry.id === world.id ? favoriteLink : undefined} href={pathFor(entry.id, "home")} title={entry.name} onClick={event => {
                    event.preventDefault()
                    onNavigate(pathFor(entry.id, "home"))
                  }}>
                    <Star />
                    <span>{entry.name}</span>
                  </a>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
            {worlds.some(entry => entry.id === world.id) && !favorites.includes(world.id) && (
              <SidebarMenuItem>
                <SidebarMenuButton onClick={() => {
                  addedFavorite.current = world.id
                  toggleFavorite(world.id)
                }}><Star /><span>收藏当前世界</span></SidebarMenuButton>
              </SidebarMenuItem>
            )}
          </SidebarMenu>
        </SidebarGroup>
        {current.area === "create" && (
          <SidebarGroup>
            <SidebarGroupLabel>创作草案</SidebarGroupLabel>
            <SidebarMenu>
              {row("创作草案", SquarePen, href("create"))}
              {row("资料", Folder, href("create", "notes"))}
              {row("蓝图", FileText, href("create", "outline"))}
            </SidebarMenu>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter className="world-footer">
        <SidebarMenu>{row("设置", Settings, current.area === "settings" ? href("settings", current.item) : href("settings"))}</SidebarMenu>
      </SidebarFooter>
    </>
  )
}
