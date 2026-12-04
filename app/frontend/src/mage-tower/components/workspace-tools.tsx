import { useState } from "react"
import { BookOpen, FileText, Search } from "lucide-react"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog"
import { api } from "../../api"
import { useWorkspaceRead } from "../workspace-data"
import { pathFor } from "../world"
import { SettingsSelect } from "./settings-select"
import { ReadStatus } from "./live-world"

export function WorkspaceSearch({ worldId, worldName, open, close, navigate }: {
  worldId: string; worldName?: string; open: boolean; close(): void; navigate(path: string): void
}) {
  const [query, setQuery] = useState('');
  const [field, setField] = useState('');
  const [submitted, setSubmitted] = useState<{ query: string; field: string; version: number }>();
  const definitions = useWorkspaceRead(open && worldId ? worldId : '', () => api.entry(worldId, worldId));
  const matches = useWorkspaceRead(open && worldId && submitted ? worldId + ':' + submitted.version : '', () => api.search(worldId, submitted!.query, submitted!.field || undefined));
  const searchTerm = field ? query : query.trim();
  const dismiss = () => { setQuery(''); setField(''); setSubmitted(undefined); close(); };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) dismiss() }}>
      <DialogContent className="live-search">
        <DialogHeader>
          <DialogTitle>搜索世界</DialogTitle>
          <DialogDescription>
            {worldName ? worldName + "的 Wiki 条目和空间资料" : "先打开一个世界，再搜索其中的资料。"}
          </DialogDescription>
        </DialogHeader>
        {worldId && (
          <form className="grid gap-3" onSubmit={(event) => {
            event.preventDefault()
            if (searchTerm) setSubmitted({ query: searchTerm, field, version: (submitted?.version ?? 0) + 1 })
          }}>
            <div className="search-input">
              <Search aria-hidden />
              <Input aria-label="搜索条目和资料" autoFocus value={query} maxLength={250}
                onChange={(event) => setQuery(event.target.value)} placeholder="搜索条目和资料…" />
            </div>
            <SettingsSelect label="按字段精确查找" value={field} onChange={setField}
              options={[{ value: "", label: "全文搜索" }, ...(definitions.data?.definitions ?? [])
                .filter((item) => !item.system && ["text", "choice"].includes(item.type))
                .map((item) => ({ value: item.id, label: item.name }))]} />
            <Button type="submit" size="sm" disabled={!searchTerm}>搜索</Button>
          </form>
        )}
        <ReadStatus {...matches} />
        <div className="live-search-results grid gap-0.5">
          {matches.data?.matches.length === 0 && <p className="panel-empty">没有匹配结果。</p>}
          {matches.data?.matches.map((item) => {
            const Icon = item.kind === "entry" ? BookOpen : FileText
            const href = pathFor(worldId, item.kind === "entry" ? "wiki" : "space", item.id)
            return (
              <Button key={href} variant="ghost" className="asset-row" onClick={() => { navigate(href); dismiss() }}>
                <Icon />
                <span className="min-w-0 grow">
                  <strong>{item.title}</strong>
                  <span>{item.excerpt}</span>
                </span>
                <span className="asset-folder">{item.source}</span>
              </Button>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
