import type { ReactNode } from "react"
import { BookOpenText, FileText, Link2 } from "lucide-react"
import ReactMarkdown from "react-markdown"
import { api } from "@/api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Page, ResourceRow } from "@/components/workspace-pages"
import { emptyState, readEntryNotes, useWorkspaceRead, workspaceState } from "@/workspace-data"
import { pathFor } from "@/world"
import { resourceText, textResourceKind, titleOf } from "../../../client/wiki"
import type { DirectoryEntry } from "../../../contracts/workspace-read"
import type { Resource } from "../../../contracts/workspace"

export function ReadStatus({ error, loading, retry }: {
  error?: string
  loading?: boolean
  retry(): void
}) {
  if (error) return <div className="panel-empty" role="alert">
    <p>读取失败。{error}</p>
    <Button size="sm" variant="outline" onClick={retry}>重试</Button>
  </div>
  return loading ? <p className="panel-empty" role="status">正在读取…</p> : null
}

export function fileLabel(path: string) {
  const slash = path.lastIndexOf("/")
  return { title: path.slice(slash + 1), group: slash < 0 ? "资料" : path.slice(0, slash).split("/").at(-1) ?? "资料" }
}

export function wikiRows(entries: DirectoryEntry[]) {
  const titles = new Map(entries.map(entry => [entry.id, entry.title]))
  return entries.filter(entry => entry.kind !== "world" && !entry.relationDefinition).map(entry => ({
    id: entry.id, title: entry.title,
    group: entry.locations.map(id => titles.get(id)).filter(Boolean).join("、") || "Wiki",
  }))
}

export function LiveDirectory({ world, type, rows, status, children }: {
  world: string
  type: "wiki" | "space"
  rows: { id: string; title: string; group: string }[]
  status?: ReactNode
  children?: ReactNode
}) {
  return <Page title={type === "wiki" ? "Wiki" : "资料"}>
    {children}
    <Card size="sm" className="workspace-section">
      <CardContent className="asset-list">
        {status}
        {rows.map(row => <ResourceRow key={row.id} href={pathFor(world, type, row.id)} title={row.title} description={row.group} file={type === "space"} />)}
        {!status && !rows.length && <p className="panel-empty">{type === "wiki" ? "暂无 Wiki 条目。" : "暂无资料。"}</p>}
      </CardContent>
    </Card>
  </Page>
}

export function LiveArticle({ world, id, revision, entries }: {
  world: string; id: string; revision: number; entries: DirectoryEntry[]
}) {
  const entry = useWorkspaceRead(id, async () => {
    const detail = await api.entry(world, id)
    return { detail, ...await readEntryNotes(detail) }
  }, true, revision)
  if (!entry.data) return <Page title="Wiki"><ReadStatus {...entry} /></Page>
  const { detail, notes, notesUnavailable } = entry.data
  const title = titleOf(workspaceState(detail), detail.object)
  const group = wikiRows(entries).find(row => row.id === id)?.group ?? "Wiki"
  const edges = <div className="flex flex-wrap gap-2">
    {detail.linked.map(link => <Button key={link.id} variant="outline" size="sm" asChild>
      <a href={pathFor(link.worldId, "wiki", link.id)}><BookOpenText />{link.title}</a>
    </Button>)}
  </div>
  return <article className="reading-page entry-page" aria-labelledby="entry-title">
    <header className="reading-header">
      <div className="reading-kicker"><BookOpenText aria-hidden /> {group}</div>
      <h1 id="entry-title">{title}</h1>
    </header>
    <ReadStatus {...entry} />
    <Tabs defaultValue="reading" className="gap-0">
      <TabsList variant="line" aria-label="条目视图" className="entry-tabs">
        <TabsTrigger value="reading">正文</TabsTrigger>
        <TabsTrigger value="fields">字段</TabsTrigger>
        <TabsTrigger value="links">关系</TabsTrigger>
      </TabsList>
      <TabsContent value="reading">
        <div className="rich-text">{notesUnavailable ? <p>正文保留为原件。</p> : <ReactMarkdown skipHtml disallowedElements={["img"]}>{notes}</ReactMarkdown>}</div>
        {detail.linked.length > 0 && <section className="entry-related">
          <h2><Link2 className="size-4" aria-hidden />关联条目</h2>{edges}
        </section>}
      </TabsContent>
      <TabsContent value="fields">
        <dl className="property-list">
          {detail.definitions.filter(def => !def.id.startsWith("sys.") && detail.object.fields[def.id]?.length).map(def =>
            <div className="contents" key={def.id}><dt>{def.name}</dt><dd>{detail.object.fields[def.id].map(value => typeof value === "object" ? JSON.stringify(value) : String(value)).join("、")}</dd></div>)}
        </dl>
      </TabsContent>
      <TabsContent value="links" className="pt-5">{edges}</TabsContent>
    </Tabs>
  </article>
}

export function LiveFile({ file, revision }: { file: Resource; revision: number }) {
  const { title, group } = fileLabel(file.path)
  const version = useWorkspaceRead(file.id + ":" + file.version, () => api.resourceVersion(file.worldId, file.id, file.version), true, revision)
  const mime = version.data?.mime
  const kind = mime && textResourceKind(file.path, mime)
  let content: string | undefined
  if (kind && version.data) {
    try { content = resourceText({ ...emptyState, resourceVersions: [version.data] }, file.id, file.version) }
    catch { /* Keep the original available through the file API. */ }
  }
  return <article className="reading-page entry-page" aria-labelledby="file-title">
    <header className="reading-header">
      <div className="reading-kicker"><FileText aria-hidden /> {group}</div>
      <h1 id="file-title">{title}</h1>
      {mime && <Badge variant="outline">{kind === "markdown" ? "Markdown" : mime}</Badge>}
    </header>
    <ReadStatus {...version} />
    <div className="rich-text">
      {content === undefined ? version.data && <p>此资料无法预览。</p> : kind === "markdown" ? <ReactMarkdown skipHtml disallowedElements={["img"]}>{content}</ReactMarkdown> : <pre>{content}</pre>}
    </div>
  </article>
}
