import type { CreationDraft } from "@/hooks/use-creation-chat"
import { useRef, useState } from "react"
import { BookOpen, FileText, Search } from "lucide-react"
import { api } from "@/api"
import { ReadStatus } from "@/components/live-workspace"
import { useWorkspaceRead } from "@/workspace-data"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { SettingsSelect } from "@/components/settings-select"
import type { SearchMatch } from "../../../contracts/workspace-read"
import {
  articleIds,
  articles,
  pathFor,
  sampleWorld,
  sourceIds,
  sources,
  type World,
} from "@/world"

export function WorkspaceSearch({
  open,
  onClose,
  world,
  navigate,
  formal = false,
  quote, aiSearch, searchDraft,
}: {
  open: boolean
  onClose: () => void
  world: World
  navigate: (path: string) => void
  formal?: boolean
  aiSearch?: (query: string) => void
  searchDraft?: CreationDraft
  quote?: (match: SearchMatch) => void
}) {
  const [input, setInput] = useState("")
  const [field, setField] = useState("")
  const [submitted, submit] = useState<{ input: string; field: string }>()
  const toComposer = useRef(false)
  const sample = world.id === sampleWorld.id
  const query = !formal ? input.trim().toLocaleLowerCase() : submitted?.field ? submitted.input : submitted?.input.trim() ?? ""
  const entries = sample
    ? articleIds.map((id) => ({
        title: articles[id].name,
        subtitle: "Wiki",
        text: articles[id].text,
        href: pathFor(world.id, "wiki", id),
        icon: BookOpen,
        match: undefined,
      }))
    : []
  const files = sample
    ? sourceIds.map((id) => ({
        title: sources[id].name,
        subtitle: "空间资料",
        text: sources[id].text,
        href: pathFor(world.id, "space", id),
        icon: FileText,
        match: undefined,
      }))
    : []
  const definitions = useWorkspaceRead(open && formal ? world.id : "", () => api.entry(world.id, world.id,true))
  const fieldName = definitions.data?.definitions.find(d => d.id === field)?.name
  const question = fieldName ? '请查找「' + fieldName + '」为「' + input + '」的条目，并列出依据。' : input.trim()
  const live = useWorkspaceRead(open && formal && world.id && query ? JSON.stringify([world.id, query, submitted?.field]) : "",
    () => api.search(world.id, query, submitted?.field || undefined))
  const results = !formal ? [...entries, ...files].filter(({ title, text }) =>
    `${title} ${text}`.toLocaleLowerCase().includes(query)
  ) : (live.data?.matches ?? []).map(match => ({
    title: match.title, subtitle: match.source,
    href: pathFor(world.id, match.kind === "entry" ? "wiki" : "space", match.id),
    icon: match.kind === "entry" ? BookOpen : FileText,
    match,
  }))
  function close() {
    setInput("")
    setField("")
    submit(undefined)
    onClose()
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close()
      }}
    >
      <DialogContent onCloseAutoFocus={event => {
        if (!toComposer.current) return
        toComposer.current = false
        event.preventDefault()
        document.querySelector<HTMLTextAreaElement>('.assistant-dock .message-box')?.focus()
      }}>
        <DialogHeader>
          <DialogTitle>{formal ? "搜索世界" : "搜索"}</DialogTitle>
          <DialogDescription>
            {world.name}的 Wiki 条目和空间资料
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (formal) submit({ input, field })
            else if (results[0]) {
              navigate(results[0].href)
              close()
            }
          }}
        >
          <div className="search-input">
            <Search />
            <Input
              aria-label="搜索条目和资料"
              autoFocus
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="搜索条目和资料…"
            />
          </div>
          {formal && world.id && <>
            <SettingsSelect label="按字段精确查找" value={field} onChange={setField} options={[
              { value: "", label: "所有内容" }, ...(definitions.data?.definitions.filter(item => !item.system)
                .map(item => ({ value: item.id, label: item.name })) ?? []),
            ]} />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" variant="outline">搜索</Button>
              {aiSearch && <Button type="button" size="sm"
                disabled={!input.trim() || Boolean(field && !fieldName || searchDraft?.busy || searchDraft?.pending || searchDraft?.upload) ||
                  (searchDraft?.search ? searchDraft.search.length + 1 : 0) + question.length > 4000}
                onClick={() => { toComposer.current = true; aiSearch(question); close() }}>AI 搜索</Button>}
              {aiSearch && <span className="text-xs text-muted-foreground">在对话中确认发送</span>}
            </div>
          </>}
        </form>
        <div className="grid gap-0.5">
          {(live.loading || live.error) ? <ReadStatus {...live} /> : results.length ? (
            results.map(({ title, subtitle, href, icon: Icon, match }) => (
              <div key={href} className="min-w-0">
              <div className="flex items-center gap-1"><Button
                variant="ghost"
                className="asset-row"
                aria-label={title}
                id={match ? `search-result-${match.id}` : undefined}
                onClick={() => {
                  navigate(href)
                  close()
                }}
              >
                <Icon />
                <span className="grow">{title}</span>
                <span className="asset-folder">{subtitle}</span>
              </Button>
              {match && quote && <Button type="button" size="sm" variant="ghost" aria-label="加入引用" aria-describedby={`search-result-${match.id}`} onClick={() => { quote(match); close() }}>引用</Button>}</div>
              {match?.excerpt && <p className="px-2 pb-1 text-xs text-muted-foreground">{match.excerpt}</p>}
              </div>
            ))
          ) : (
            <p className="panel-empty">
              {query ? "没有匹配结果。" : "暂无可搜索的条目或资料。"}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
