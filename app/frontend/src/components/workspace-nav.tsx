import {useLanguage} from '../language.tsx';
import type { ReactNode } from "react"
import {
  BookOpen,
  Castle,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Clock3,
  FileText,
  Folder,
  Globe2,
  History,
  House,
  ListChecks,
  Network,
  Plus,
  Search,
  Settings,
  SquarePen,
  Star,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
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
} from "@/components/ui/sidebar"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type { NavigationExpansion } from "@/hooks/use-workbench-navigation"
import { pathFor, sampleWorld, type View, type World } from "@/world"

type NavProps = {
  current: View
  world: World
  worlds: World[]
  onNavigate: (path: string) => void
  onSearch: () => void
  expansion: NavigationExpansion
  live?: boolean
  worldSwitch?: ReactNode
  favorites?: World[]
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
  onNavigate,
  onSearch,
  expansion,
  live,
  worldSwitch,
  favorites = [],
}: NavProps) {
  const {t}=useLanguage()
  const draftLabel = live ? "世界草案" : "创作草案"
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
        {worldSwitch ?? <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              className="world-switch"
              aria-label={`选择世界 · ${world.name}`}
            >
              <Castle />
              <span title={world.name}>{world.name}</span>
              <ChevronDown className="world-chevron" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            sideOffset={6}
            className="min-w-48"
          >
            <DropdownMenuLabel>切换世界</DropdownMenuLabel>
            {worlds.map((entry) => (
              <DropdownMenuItem
                key={entry.id}
                onSelect={() => {
                  if (entry.id !== world.id)
                    onNavigate(pathFor(entry.id, "home"))
                }}
              >
                <Castle />
                <span className="truncate">{entry.name}</span>
                {entry.id === world.id && (
                  <Check className="ml-auto" aria-label="当前世界" />
                )}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            {live && <DropdownMenuItem onSelect={() => onNavigate(pathFor("", "home"))}>
              <House /> 所有世界
            </DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => onNavigate(href("create"))}>
              <Plus />
              创建世界
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>}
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
            {live && row("草案", SquarePen, pathFor("", "home", "drafts"))}
            {row("任务", ClipboardList, href("tasks"))}
            {row(t("history"), History, href("history"))}
          </SidebarMenu>
        </SidebarGroup>
        {(!live || world.id) && <SidebarGroup>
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
                  current.item !== "graph" &&
                  current.item !== "timeline"
              )}
              {live && subRow("关系图", Network, href("wiki", "graph"))}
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
        {live && favorites.length > 0 && <SidebarGroup>
          <SidebarGroupLabel>收藏</SidebarGroupLabel>
          <SidebarMenu>{favorites.map(entry => row(entry.name, Star, pathFor(entry.id, "home")))}</SidebarMenu>
        </SidebarGroup>}
        {!live && <SidebarGroup>
          <SidebarGroupLabel>收藏</SidebarGroupLabel>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild>
                <a
                  href={pathFor(sampleWorld.id, "home")}
                  onClick={(event) => {
                    event.preventDefault()
                    onNavigate(pathFor(sampleWorld.id, "home"))
                  }}
                >
                  <Star />
                  <span>{sampleWorld.name}</span>
                </a>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>}
        {current.area === "create" && (
          <SidebarGroup>
            <SidebarGroupLabel>{draftLabel}</SidebarGroupLabel>
            <SidebarMenu>
              {row(draftLabel, SquarePen, href("create"))}
              {row("资料", Folder, href("create", "notes"))}
              {row("世界设定", FileText, href("create", "outline"))}
            </SidebarMenu>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter className="world-footer">
        <SidebarMenu>{row("设置", Settings, href("settings"))}</SidebarMenu>
      </SidebarFooter>
    </>
  )
}
