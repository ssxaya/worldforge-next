import { useId, useRef, type ReactNode } from "react"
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

type Link = { href: string; title: string }
export type Article = { title: string; section: string; kind?: string; location?: string }

export function LiveReadingPage({
  article, status, tab, changeTab, body, profile, fields, related, relations, editor,
}: {
  article: Article
  status?: ReactNode
  tab: string
  changeTab(value: string): void
  body: ReactNode
  profile?: ReactNode
  fields: ReactNode
  related: (Link & { relation?: boolean })[]
  relations: ReactNode
  editor?: ReactNode
}) {
  const title = useId()
  const relatedTitle = useId()
  const readingLinks = profile ? related.filter(link => !link.relation) : related
  const edges = (links: Link[]) => (
    <div className="flex flex-wrap gap-2">
      {links.map((other) => (
        <Button key={other.href} variant="outline" size="sm" asChild>
          <a href={other.href}>
            <BookOpenText />
            {other.title}
          </a>
        </Button>
      ))}
    </div>
  )
  return (
    <article className="reading-page entry-page wiki-article" aria-labelledby={title}>
      <header className="reading-header">
        <div className="reading-kicker">
          <BookOpenText aria-hidden /> {article.section}
        </div>
        <h1 id={title}>{article.title}</h1>
        {(article.kind || article.location) && (
          <div className="entry-meta">
            {article.kind && <Badge variant="secondary">{article.kind}</Badge>}
            {article.location && <span>{article.location}</span>}
          </div>
        )}
      </header>
      {status}
        <Tabs value={tab} onValueChange={changeTab} className={editor === undefined ? "gap-0" : "hidden"}>
          <TabsList variant="line" aria-label="条目视图" className="entry-tabs">
            <TabsTrigger value="reading">正文</TabsTrigger>
            <TabsTrigger value="fields">字段</TabsTrigger>
            <TabsTrigger value="links">关系</TabsTrigger>
          </TabsList>
          <TabsContent value="reading">
            {editor === undefined && <div className="wiki-columns">{profile}<div className="rich-text">{body}</div></div>}
            {readingLinks.length > 0 && (
              <section className="entry-related" aria-labelledby={relatedTitle}>
                <h2 id={relatedTitle}>
                  <Link2 className="size-4" aria-hidden />
                  关联条目
                </h2>
                {edges(readingLinks)}
              </section>
            )}
          </TabsContent>
          <TabsContent value="fields">{fields}</TabsContent>
          <TabsContent value="links" forceMount hidden={tab !== "links"} className="pt-5">
            <div className="wiki-relation-tools">
              <section className="wiki-relation-overview" aria-label="关联条目">
                <h2><Link2 aria-hidden />关联条目</h2>
                {related.length ? edges(related) : <p className="wiki-note">暂无结构化关系。</p>}
              </section>
              {relations}
            </div>
          </TabsContent>
        </Tabs>
      {editor !== undefined && (
        <div className="entry-editor">{editor}</div>
      )}
    </article>
  )
}

export function LiveFileReadingPage({ title, folder, format, children, tools }: {
  title: string; folder?: string; format?: string; children: ReactNode; tools?: ReactNode
}) {
  const heading = useId()
  return (
    <article className="reading-page entry-page" aria-labelledby={heading}>
      <header className="reading-header">
        <div className="reading-kicker">
          <FileText aria-hidden /> {folder ?? "资料"}
        </div>
        <h1 id={heading}>{title}</h1>
        {format && <Badge variant="outline">{format}</Badge>}
      </header>
      <Separator />
      {children}
      {tools}
    </article>
  )
}
