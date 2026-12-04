import type { ReactNode } from "react"
import {
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  ClipboardList,
  Clock3,
  FileText,
  Folder,
  History,
  ListChecks,
} from "lucide-react"
import { Button } from "./ui/button"
import { Badge } from "./ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible"
import { pathFor, type World } from "../world"

export function ResourceRow({
  href,
  title,
  description,
  file = false,
}: {
  href: string
  title: string
  description?: string
  file?: boolean
}) {
  const Icon = file ? FileText : BookOpen
  return (
    <Button asChild variant="ghost" className="asset-row">
      <a href={href} aria-label={title}>
        <Icon />
        <span className="min-w-0 grow truncate">{title}</span>
        {description && <span className="asset-folder max-w-[35%] truncate" title={description}>{description}</span>}
        <ChevronRight />
      </a>
    </Button>
  )
}

export function WorkspacePage({
  title,
  description,
  children,
  className = "",
}: {
  title: string
  description?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={`reading-page ${className}`}>
      <header className="reading-header">
        <h1>{title}</h1>
        {description && <p className="reading-description">{description}</p>}
      </header>
      {children}
    </section>
  )
}

export function HomeDashboard({
  world, notes, counts, reading, readingLoaded, readingStatus, task, taskStatus, blueprint,
}: {
  world: World
  notes?: string
  counts: { entries?: number; files?: number; tasks?: number; blueprintEdits?: number }
  reading: Parameters<typeof ResourceRow>[0][]
  readingLoaded: boolean
  readingStatus: ReactNode
  task?: { href: string; title: string; status: string }
  taskStatus: ReactNode
  blueprint: ReactNode
}) {
  const overview = [
    {
      label: "Wiki 条目",
      count: counts.entries,
      href: pathFor(world.id, "wiki", "index"),
      icon: BookOpen,
    },
    {
      label: "空间资料",
      count: counts.files,
      href: pathFor(world.id, "space", "files"),
      icon: Folder,
    },
    {
      label: "任务记录",
      count: counts.tasks,
      href: pathFor(world.id, "tasks"),
      icon: ClipboardList,
    },
    {
      label: "蓝图修改",
      count: counts.blueprintEdits,
      href: pathFor(world.id, "history", world.id),
      icon: History,
    },
  ]
  return (
    <section className="reading-page dashboard-page">
      <header className="reading-header">
        <p className="reading-kicker">工作台概览</p>
        <h1>{world.name}</h1>
        {notes && (
          <p className="reading-description whitespace-pre-wrap">
            {notes}
          </p>
        )}
      </header>
      <div className="overview-grid">
        {overview.map(({ label, count, href, icon: Icon }) => (
          <a key={label} href={href} className="overview-link">
            <Card size="sm">
              <CardHeader>
                <CardTitle>
                  <Icon />
                  {label}
                  <ArrowUpRight />
                </CardTitle>
              </CardHeader>
              <CardContent>{count ?? "—"}</CardContent>
            </Card>
          </a>
        ))}
      </div>
      <div className="dashboard-panels">
        <Card size="sm" className="workspace-section">
          <CardHeader>
            <CardTitle>继续阅读</CardTitle>
          </CardHeader>
          <CardContent className="asset-list">
            {readingStatus}
            {reading.map(resource => <ResourceRow key={resource.href} {...resource} />)}
            {readingLoaded && !reading.length && <p className="panel-empty">暂无可继续阅读的条目或资料。</p>}
          </CardContent>
        </Card>
        <Card size="sm" className="workspace-section">
          <CardHeader>
            <CardTitle>任务动态</CardTitle>
          </CardHeader>
          <CardContent className="asset-list">
            {taskStatus}
            {task ? (
              <Button variant="ghost" className="asset-row" asChild>
                <a href={task.href}>
                  <ListChecks />
                  <span className="grow truncate">{task.title}</span>
                  <span className="asset-folder">{task.status}</span>
                  <ChevronRight />
                </a>
              </Button>
            ) : counts.tasks === 0 && (
              <p className="panel-empty">暂无任务。</p>
            )}
          </CardContent>
        </Card>
      </div>
      {blueprint}
    </section>
  )
}

type Resource = Parameters<typeof ResourceRow>[0]

function ResourceList({ rows, empty }: { rows: Resource[]; empty: string }) {
  return rows.length ? (
    <div className="asset-list">
      {rows.map((row) => <ResourceRow key={row.href} {...row} />)}
    </div>
  ) : (
    <p className="panel-empty">{empty}</p>
  )
}

export function WikiIndex({ rows, children }: { rows: Resource[]; children: ReactNode }) {
  return (
    <WorkspacePage title="Wiki" className="live-panel">
      {rows.length ? (
        <Card size="sm" className="workspace-section">
          <CardContent>
            <ResourceList rows={rows} empty="这个世界还没有 Wiki 条目。" />
          </CardContent>
        </Card>
      ) : (
        <p className="panel-empty">这个世界还没有 Wiki 条目。</p>
      )}
      {children}
    </WorkspacePage>
  )
}

export function WorldOverviewPage({ world, notes, rows, children }: { world: World; notes?: string; rows: Resource[]; children: ReactNode }) {
  return (
    <WorkspacePage title="世界总览" description={<><strong>{world.name}</strong>{notes && <> · {notes}</>}</>}>
      <Card size="sm" className="workspace-section">
        <CardHeader><CardTitle>世界内容</CardTitle></CardHeader>
        <CardContent className="asset-list">
          <ResourceRow href={pathFor(world.id, "wiki", "index")} title="Wiki" description={rows.length + " 个条目"} />
          <Button variant="ghost" className="asset-row" asChild>
            <a href={pathFor(world.id, "wiki", "timeline")}>
              <Clock3 />
              <span className="grow">时间线</span>
              <span className="asset-folder">待接入</span>
              <ChevronRight />
            </a>
          </Button>
        </CardContent>
      </Card>
      {rows.length > 0 && (
        <Card size="sm" className="workspace-section">
          <CardHeader><CardTitle>条目</CardTitle></CardHeader>
          <CardContent><ResourceList rows={rows} empty="暂无条目。" /></CardContent>
        </Card>
      )}
      {children}
    </WorkspacePage>
  )
}

export function SourcesPage({ worldId, worldName, overview, rows, children }: {
  worldId: string; worldName?: string; overview: boolean; rows?: Resource[]; children: ReactNode
}) {
  return (
    <WorkspacePage title={overview ? "空间总览" : "资料"} className="live-panel"
      description={overview ? `保存${worldName ?? "当前世界"}的原始资料和草稿，供查阅、引用和检查。` : undefined}>
      {rows && (
        <Card size="sm" className="workspace-section">
          {overview && (
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>资料</CardTitle>
              <Button variant="outline" size="sm" asChild>
                <a href={pathFor(worldId, "space", "files")}>浏览目录<ArrowUpRight /></a>
              </Button>
            </CardHeader>
          )}
          <CardContent><ResourceList rows={rows} empty="这个空间还没有资料。" /></CardContent>
        </Card>
      )}
      {overview && (
        <Card size="sm" className="workspace-section">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>检查</CardTitle>
            <Button variant="outline" size="sm" asChild>
              <a href={pathFor(worldId, "space", "checks")}>查看检查<ArrowUpRight /></a>
            </Button>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">这个空间还没有检查结果。</CardContent>
        </Card>
      )}
      {children}
    </WorkspacePage>
  )
}

export function TimelinePage() {
  return (
    <WorkspacePage title="时间线">
      <p className="panel-empty">时间线待接入。</p>
    </WorkspacePage>
  )
}

export function ChecksPage() {
  return (
    <WorkspacePage title="检查" description="在这里查看设定冲突、一致性或资料缺漏，并回到原文核对。">
      <p className="panel-empty">暂无检查结果。</p>
    </WorkspacePage>
  )
}

export function TaskQueue({ children }: { children: ReactNode }) {
  return <WorkspacePage title="任务" className="live-panel">{children}</WorkspacePage>
}

export function TaskRecord({ title, status, step, children }: {
  title: string; status: string; step: string; children: ReactNode
}) {
  return (
    <Card size="sm" className="workspace-section">
      <CardHeader><CardTitle role="heading" aria-level={3}>{title}</CardTitle></CardHeader>
      <CardContent className="grid justify-items-start gap-3">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Badge variant="secondary">{status}</Badge>
          <span>{step}</span>
        </div>
        {children}
      </CardContent>
    </Card>
  )
}

const changeDate = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "short",
})

export function ChangeHistory({ children }: { children: ReactNode }) {
  return <WorkspacePage title="修改历史" className="live-panel">
    <div className="grid gap-2">{children}</div>
  </WorkspacePage>
}

export function ChangeRecord({ revision, at, children }: { revision: number; at: string; children: ReactNode }) {
  return (
    <Collapsible>
      <Card size="sm" className="workspace-section">
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle>版本 {revision}</CardTitle>
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm">查看变更<ChevronRight /></Button>
          </CollapsibleTrigger>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">{changeDate.format(new Date(at))}</CardContent>
        <CollapsibleContent>
          <CardContent className="change-detail">{children}</CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  )
}
