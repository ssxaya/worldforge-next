import { useRef } from "react"
import { BookOpenText, FileText, Link2, Sparkles } from "lucide-react"
import ReactMarkdown from "react-markdown"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { articles, sources, type ArticleId, type SourceId } from "@/world"

export function ReadingPage({
  id,
  text,
  draft,
  setDraft,
}: {
  id: ArticleId
  text: string
  draft?: string
  setDraft: (text: string) => void
}) {
  const article = articles[id]
  const edges = (
    <div className="flex flex-wrap gap-2">
      {article.related.map((other) => (
        <Button key={other} variant="outline" size="sm" asChild>
          <a href={`#wiki/${other}`}>
            <BookOpenText />
            {articles[other].name}
          </a>
        </Button>
      ))}
    </div>
  )
  return (
    <article className="reading-page entry-page" aria-labelledby="entry-title">
      <header className="reading-header">
        <div className="reading-kicker">
          <BookOpenText aria-hidden /> {article.section}
        </div>
        <h1 id="entry-title">{article.name}</h1>
        <div className="entry-meta">
          <Badge variant="secondary">{article.kind}</Badge>
          <span>{article.location}</span>
        </div>
      </header>
      {draft === undefined ? (
        <Tabs key={id} defaultValue="reading" className="gap-0">
          <TabsList variant="line" aria-label="条目视图" className="entry-tabs">
            <TabsTrigger value="reading">正文</TabsTrigger>
            <TabsTrigger value="fields">字段</TabsTrigger>
            <TabsTrigger value="links">关系</TabsTrigger>
          </TabsList>
          <TabsContent value="reading">
            <div className="rich-text">
              <ReactMarkdown skipHtml disallowedElements={["img"]}>
                {text}
              </ReactMarkdown>
            </div>
            <section className="entry-related" aria-labelledby="related-title">
              <h2 id="related-title">
                <Link2 className="size-4" aria-hidden />
                关联条目
              </h2>
              {edges}
            </section>
          </TabsContent>
          <TabsContent value="fields">
            <dl className="property-list">
              <dt>类型</dt>
              <dd>{article.kind}</dd>
              <dt>地点</dt>
              <dd>{article.location}</dd>
              <dt>目录</dt>
              <dd>{article.section}</dd>
            </dl>
          </TabsContent>
          <TabsContent value="links" className="pt-5">
            {edges}
          </TabsContent>
        </Tabs>
      ) : (
        <div className="entry-editor grid gap-3">
          <Label htmlFor="entry-draft">正文</Label>
          <Textarea
            id="entry-draft"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className="min-h-72"
            autoFocus
          />
        </div>
      )}
    </article>
  )
}

export function FileReadingPage({ id }: { id: SourceId }) {
  const source = sources[id]
  return (
    <article className="reading-page entry-page" aria-labelledby="file-title">
      <header className="reading-header">
        <div className="reading-kicker">
          <FileText aria-hidden /> {source.folder}
        </div>
        <h1 id="file-title">{source.name}</h1>
        <Badge variant="outline">Markdown</Badge>
      </header>
      <Separator />
      <div className="rich-text">
        <ReactMarkdown skipHtml disallowedElements={["img"]}>
          {source.text}
        </ReactMarkdown>
      </div>
    </article>
  )
}

export function SelectedSource({
  id,
  addQuote,
}: {
  id: SourceId
  addQuote: (source: SourceId, text: string) => void
}) {
  const selection = useRef("")
  return (
    <ContextMenu>
      <ContextMenuTrigger className="select-text" asChild>
        <div
          onContextMenuCapture={(event) => {
            const chosen = window.getSelection()
            selection.current =
              chosen &&
              event.currentTarget.contains(chosen.anchorNode) &&
              event.currentTarget.contains(chosen.focusNode)
                ? chosen.toString().trim()
                : ""
          }}
        >
          <FileReadingPage id={id} />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onSelect={() => {
            addQuote(id, selection.current)
            window.getSelection()?.removeAllRanges()
          }}
        >
          <Sparkles />向 AI 提问
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
