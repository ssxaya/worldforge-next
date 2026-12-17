import { FileTree } from './file-tree'
import { useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Page, ResourceRow } from "@/components/workspace-pages"
import { pathFor } from "@/world"
import type { DirectoryEntry } from "../../../contracts/workspace-read"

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
  return { title: path.slice(slash + 1), group: slash < 0 ? "资料" : path.slice(0, slash) }
}

export function wikiRows(entries: DirectoryEntry[], multipleLocations = false) {
  const titles = new Map(entries.map(entry => [entry.id, entry.title]))
  return entries.filter(entry => entry.kind !== "world" && !entry.relationDefinition).flatMap(entry => {
    const locations = entry.locations.flatMap(id => titles.get(id) ?? [])
    const groups = multipleLocations && locations.length ? [...new Set(locations)] : [locations.join("、") || "Wiki"]
    return groups.map(group => ({ id: entry.id, title: entry.title, group }))
  })
}

export function LiveDirectory({ world, type, rows, status, actions, empty, children }: {
  world: string
  type: "wiki" | "space"
  rows: { id: string; title: string; group: string }[]
  status?: ReactNode
  actions?: ReactNode
  empty?: ReactNode
  children?: ReactNode
}) {
  const [filter, search] = useState("")
  const large = type === "space" && rows.length > 12
  const matching = large ? rows.filter(row => (row.group+"/"+row.title).toLowerCase().includes(filter.toLowerCase())) : rows
  return <Page title={type === "wiki" ? "Wiki" : "资料"} actions={actions}>
    {children}
    <Card size="sm" className="workspace-section">
      <CardContent className="asset-list">
        {status}
        {large && <label>查找资料 <input type="search" value={filter} onChange={e => search(e.target.value)} /> · {matching.length} 份</label>}
        {type === "space" ? <FileTree key={world} label="空间文件" items={matching}
          path={row => row.group ? row.group + '/' + row.title : row.title}
          render={row => <ResourceRow href={pathFor(world, type, row.id)} title={row.title} file accessibleLabel={row.title} />} /> :
          matching.map(row => <ResourceRow key={row.id} href={pathFor(world, type, row.id)} title={row.title} description={row.group} file={false} accessibleLabel={row.title} />)}
        {!status && !rows.length && (empty ?? <p className="panel-empty">{type === "wiki" ? "这个世界还没有 Wiki 条目。" : "暂无资料。"}</p>)}
      </CardContent>
    </Card>
  </Page>
}
