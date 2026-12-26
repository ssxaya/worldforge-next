import {useLanguage} from '../language.tsx';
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
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  articles,
  articleIds,
  sources,
  sourceIds,
  pathFor,
  sampleWorld,
  type Change,
  type World,
} from "@/world"
import type { WorldDraft } from "@/components/module-view"

const taskTitle = "校对星钟异常处理规则"

export function ResourceRow({
  href,
  title,
  description,
  file = false,
  accessibleLabel,
}: {
  href: string
  title: string
  description?: string
  file?: boolean
  accessibleLabel?: string
}) {
  const Icon = file ? FileText : BookOpen
  return (
    <Button asChild variant="ghost" className="asset-row">
      <a href={href} aria-label={accessibleLabel}>
        <Icon />
        <span className="min-w-0 grow truncate">{title}</span>
        {description && <span className="asset-folder">{description}</span>}
        <ChevronRight />
      </a>
    </Button>
  )
}

export function Page({
  title,
  description,
  actions,
  children,
}: {
  title: string
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="reading-page">
      <header className="reading-header">
        {actions ? <div className="reading-title-row"><h1>{title}</h1>{actions}</div> : <h1>{title}</h1>}
        {description && <p className="reading-description">{description}</p>}
      </header>
      {children}
    </section>
  )
}

export function TaskRecord({ title, status, step, children }: {
  title: string; status: string; step: string; children: ReactNode
}) {
  return <Card size="sm" className="workspace-section">
    <CardHeader><CardTitle role="heading" aria-level={3}>{title}</CardTitle></CardHeader>
    <CardContent className="grid justify-items-start gap-3">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Badge variant="secondary">{status}</Badge><span>{step}</span>
      </div>
      {children}
    </CardContent>
  </Card>
}

export function HomeDashboard({
  world,
  changes,
  draft,
  live,
}: {
  world: World
  changes: Change[]
  draft?: WorldDraft
  live?: { wikiCount: number; fileCount: number; recent: ReactNode; blueprint?: ReactNode; tasks?: number; task?: ReactNode }
}) {
  const {t}=useLanguage()
  const demo = world.id === sampleWorld.id
  const overview = [
    {
      label: "Wiki 条目",
      count: live?.wikiCount ?? (demo ? articleIds.length : 0),
      href: pathFor(world.id, "wiki", "index"),
      icon: BookOpen,
    },
    {
      label: "空间资料",
      count: live?.fileCount ?? (demo ? sourceIds.length : 0),
      href: pathFor(world.id, "space", "files"),
      icon: Folder,
    },
    {
      label: "任务记录",
      count: live?.tasks ?? (demo ? 1 : 0),
      href: pathFor(world.id, "tasks"),
      icon: ClipboardList,
    },
    {
      label: t("historyLink"),
      count: demo ? changes.length : 0,
      href: pathFor(world.id, "history"),
      icon: History,
    },
  ]
  return (
    <section className="reading-page dashboard-page">
      <header className="reading-header">
        <p className="reading-kicker">工作台概览</p>
        <h1>{world.name}</h1>
        {world.notes && (
          <p className="reading-description whitespace-pre-wrap">
            {world.notes}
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
              <CardContent>{count}</CardContent>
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
            {demo ? (
              <>
                <ResourceRow
                  href="#wiki/clock"
                  title={articles.clock.name}
                  description="Wiki"
                />
                <ResourceRow
                  href="#space/night"
                  title={sources.night.name}
                  description="资料"
                  file
                />
              </>
            ) : live?.recent || (
              <p className="panel-empty">这个世界还没有条目或资料。</p>
            )}
          </CardContent>
        </Card>
        <Card size="sm" className="workspace-section">
          <CardHeader>
            <CardTitle>任务动态</CardTitle>
          </CardHeader>
          <CardContent className="asset-list">
            {demo ? (
              <Button variant="ghost" className="asset-row" asChild>
                <a href="#space/checks">
                  <ListChecks />
                  <span className="grow truncate">{taskTitle}</span>
                  <span className="asset-folder">已完成</span>
                  <ChevronRight />
                </a>
              </Button>
            ) : live?.task || (
              <p className="panel-empty">暂无任务。</p>
            )}
            {draft && (
              <Button variant="ghost" className="asset-row" asChild>
                <a href={pathFor(world.id, "home", "drafts")}>
                  <FileText />
                  <span className="grow truncate">
                    {draft.name || "未命名世界"}
                  </span>
                  <span className="asset-folder">草案</span>
                  <ChevronRight />
                </a>
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
      {live?.blueprint}
    </section>
  )
}

export function DraftsIndex({
  world,
  draft,
}: {
  world: World
  draft?: WorldDraft
}) {
  return (
    <Page title="草案">
      {draft ? (
        <Card size="sm" className="workspace-section">
          <CardContent>
            <ResourceRow
              href={pathFor(world.id, "create")}
              title={draft.name || "未命名世界"}
              file
            />
          </CardContent>
        </Card>
      ) : (
        <p className="panel-empty">暂无草案。</p>
      )}
    </Page>
  )
}

export function WorldOverview({ world,count=0 }: { world: World; count?:number }) {
  const isSample = world.id === sampleWorld.id
  return (
    <Page
      title="世界总览"
      description={
        <>
          <strong>{world.name}</strong>
          {world.notes && <> · {world.notes}</>}
        </>
      }
    >
      <Card size="sm" className="workspace-section">
        <CardHeader>
          <CardTitle>世界内容</CardTitle>
        </CardHeader>
        <CardContent className="asset-list">
          <ResourceRow
            href={pathFor(world.id, "wiki", "index")}
            title="Wiki"
            description={`${isSample ? articleIds.length : count} 个条目`}
          />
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
      {isSample && (
        <Card size="sm" className="workspace-section">
          <CardHeader>
            <CardTitle>条目</CardTitle>
          </CardHeader>
          <CardContent className="asset-list">
            {articleIds.map((id) => (
              <ResourceRow
                key={id}
                href={`#wiki/${id}`}
                title={articles[id].name}
                description={articles[id].section}
              />
            ))}
          </CardContent>
        </Card>
      )}
    </Page>
  )
}

export function WikiIndex({ isSample }: { isSample: boolean }) {
  return (
    <Page title="Wiki">
      {isSample ? (
        <Card size="sm" className="workspace-section">
          <CardContent className="asset-list">
            {articleIds.map((id) => (
              <ResourceRow
                key={id}
                href={`#wiki/${id}`}
                title={articles[id].name}
                description={articles[id].section}
              />
            ))}
          </CardContent>
        </Card>
      ) : (
        <p className="panel-empty">这个世界还没有 Wiki 条目。</p>
      )}
    </Page>
  )
}

export function TimelinePage() {
  return (
    <Page title="时间线">
      <p className="panel-empty">时间线待接入。</p>
    </Page>
  )
}

function SourceList({ isSample }: { isSample: boolean }) {
  return isSample ? (
    <div className="asset-list">
      {sourceIds.map((id) => (
        <ResourceRow
          key={id}
          href={`#space/${id}`}
          title={sources[id].name}
          description={sources[id].folder}
          file
        />
      ))}
    </div>
  ) : (
    <p className="panel-empty">这个空间还没有资料。</p>
  )
}

export function SourcesIndex({ isSample }: { isSample: boolean }) {
  return (
    <Page title="资料">
      <Card size="sm" className="workspace-section">
        <CardContent>
          <SourceList isSample={isSample} />
        </CardContent>
      </Card>
    </Page>
  )
}

export function SpaceOverview({ world, files,checkStatus }: { world: World; checkStatus?:string; files?: import("../../../contracts/workspace").Resource[] }) {
  const isSample = world.id === sampleWorld.id
  return (
    <Page
      title="空间总览"
      description={`保存${world.name}的原始资料和草稿，供查阅、引用和检查。`}
    >
      <Card size="sm" className="workspace-section">
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>资料</CardTitle>
          <Button variant="outline" size="sm" asChild>
            <a href={pathFor(world.id, "space", "files")}>
              {isSample ? "浏览目录" : "浏览目录与导入"}
              <ArrowUpRight />
            </a>
          </Button>
        </CardHeader>
        <CardContent>
          {isSample || !files?.length ? <SourceList isSample={isSample} /> : <div className="asset-list">
            <p>共 {files.length} 份资料</p>
            {files.slice(0,5).map(file => <ResourceRow key={file.id} title={file.path.split('/').at(-1) ?? file.path}
              description={file.path.split('/').slice(0,-1).join('/')} file href={pathFor(world.id,"space",file.id)} />)}
          </div>}
        </CardContent>
      </Card>
      <Card size="sm" className="workspace-section">
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>检查</CardTitle>
          <Button variant="outline" size="sm" asChild>
            <a href={pathFor(world.id, "space", "checks")}>
              查看检查
              <ArrowUpRight />
            </a>
          </Button>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          {isSample
            ? `最近的示例结果：${taskTitle}，有 1 处待补充。`
            : checkStatus ?? "这个空间还没有检查结果。"}
        </CardContent>
      </Card>
    </Page>
  )
}

export function TaskQueue({ isSample }: { isSample: boolean }) {
  return (
    <Page title="任务">
      {isSample ? (
        <Card size="sm" className="workspace-section">
          <CardHeader>
            <CardTitle>{taskTitle}</CardTitle>
          </CardHeader>
          <CardContent className="grid justify-items-start gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Badge variant="secondary">已完成</Badge>
              <span>示例检查任务 · 发现 1 处待补充</span>
            </div>
            <Button variant="outline" asChild>
              <a href="#space/checks">
                查看检查结果
                <ArrowUpRight />
              </a>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <p className="panel-empty">暂无任务。</p>
      )}
    </Page>
  )
}

export function ChecksPage({ isSample }: { isSample: boolean }) {
  return (
    <Page
      title="检查"
      description="在这里查看设定冲突、一致性或资料缺漏，并回到原文核对。"
    >
      {isSample ? (
        <Card size="sm" className="workspace-section">
          <CardHeader>
            <CardTitle>星钟室缺少铜环停转的处理步骤</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <div className="flex gap-2">
              <Badge variant="secondary">待补充</Badge>
              <Badge variant="outline">示例结果</Badge>
            </div>
            <p>
              Wiki
              的「报时与校准」只说明阴天如何校准。手记还写了停转或异常读数时的交接步骤。
            </p>
            <blockquote className="border-l pl-3 text-muted-foreground">
              铜环停转或读数异常时，在一层值夜簿写明刻数与天气。
            </blockquote>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" asChild>
                <a href="#space/night">
                  <FileText />
                  值夜手记
                </a>
              </Button>
              <Button variant="outline" size="sm" asChild>
                <a href="#wiki/clock">
                  <BookOpen />
                  星钟室
                </a>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <p className="panel-empty">暂无检查结果。</p>
      )}
    </Page>
  )
}

export function ChangeHistory({ changes }: { changes: Change[] }) {
  const {t,date}=useLanguage()
  return (
    <Page title={t("history")}>
      {changes.length ? (
        <div className="grid gap-2">
          {changes.map((change, index) => (
            <Collapsible key={`${change.at}-${index}`}>
              <Card size="sm" className="workspace-section">
                <CardHeader className="flex-row items-center justify-between">
                  <CardTitle>{t('editTitle',{title:articles[change.article].name})}</CardTitle>
                  <CollapsibleTrigger asChild>
                    <Button variant="ghost" size="sm">
                      {t('viewChanges')}
                      <ChevronRight />
                    </Button>
                  </CollapsibleTrigger>
                </CardHeader>
                <CardContent className="text-sm text-muted-foreground">
                  {date(change.at)}
                </CardContent>
                <CollapsibleContent>
                  <CardContent className="change-detail">
                    <div>
                      <h3>{t('before')}</h3>
                      <p>{change.before}</p>
                    </div>
                    <div>
                      <h3>{t('after')}</h3>
                      <p>{change.after}</p>
                    </div>
                  </CardContent>
                </CollapsibleContent>
              </Card>
            </Collapsible>
          ))}
        </div>
      ) : (
        <p className="panel-empty">
          {t('noSaved')}
        </p>
      )}
    </Page>
  )
}
