import type { ReactNode } from "react"
import { ArrowUpRight, BookOpen, ChevronRight, ClipboardList, FileText, Folder, History, ListChecks } from "lucide-react"
import { Button } from "./ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card"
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
        <span className="min-w-0 grow truncate" title={title}>{title}</span>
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
