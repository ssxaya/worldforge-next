import { useState } from "react"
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
}: {
  open: boolean
  onClose: () => void
  world: World
  navigate: (path: string) => void
}) {
  const [input, setInput] = useState("")
  const query = input.trim().toLocaleLowerCase()
  const sample = world.id === sampleWorld.id
  const entries = sample
    ? articleIds.map((id) => ({
        title: articles[id].name,
        subtitle: "Wiki",
        text: articles[id].text,
        href: pathFor(world.id, "wiki", id),
        icon: BookOpen,
      }))
    : []
  const files = sample
    ? sourceIds.map((id) => ({
        title: sources[id].name,
        subtitle: "空间资料",
        text: sources[id].text,
        href: pathFor(world.id, "space", id),
        icon: FileText,
      }))
    : []
  const live = useWorkspaceRead(open && !sample && world.id && query ? world.id + ":" + query : "", () => api.search(world.id, query))
  const results = sample ? [...entries, ...files].filter(({ title, text }) =>
    `${title} ${text}`.toLocaleLowerCase().includes(query)
  ) : (live.data?.matches ?? []).map(match => ({
    title: match.title, subtitle: match.source,
    href: pathFor(world.id, match.kind === "entry" ? "wiki" : "space", match.id),
    icon: match.kind === "entry" ? BookOpen : FileText,
  }))
  function close() {
    setInput("")
    onClose()
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>搜索</DialogTitle>
          <DialogDescription>
            {world.name}的 Wiki 条目和空间资料
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (results[0]) {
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
        </form>
        <div className="grid gap-0.5">
          {(live.loading || live.error) ? <ReadStatus {...live} /> : results.length ? (
            results.map(({ title, subtitle, href, icon: Icon }) => (
              <Button
                key={href}
                variant="ghost"
                className="asset-row"
                onClick={() => {
                  navigate(href)
                  close()
                }}
              >
                <Icon />
                <span className="grow">{title}</span>
                <span className="asset-folder">{subtitle}</span>
              </Button>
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
