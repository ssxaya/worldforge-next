import { useId, type ReactNode } from "react"
import { BookOpenText, FileText, Link2 } from "lucide-react"
import { Badge } from "./ui/badge"
import { Button } from "./ui/button"
import { Separator } from "./ui/separator"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs"

type Link = { href: string; title: string }
export type Article = { title: string; section: string; kind?: string; location?: string }

export function ReadingPage({
  article, status, tab, changeTab, body, fields, related, relations, editor,
}: {
  article: Article
  status?: ReactNode
  tab: string
  changeTab(value: string): void
  body: ReactNode
  fields: ReactNode
  related: Link[]
  relations: ReactNode
  editor?: ReactNode
}) {
  const title = useId()
  const relatedTitle = useId()
  const edges = (
    <div className="flex flex-wrap gap-2">
      {related.map((other) => (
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
    <article className="reading-page entry-page" aria-labelledby={title}>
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
      {editor === undefined ? (
        <Tabs value={tab} onValueChange={changeTab} className="gap-0">
          <TabsList variant="line" aria-label="条目视图" className="entry-tabs">
            <TabsTrigger value="reading">正文</TabsTrigger>
            <TabsTrigger value="fields">字段</TabsTrigger>
            <TabsTrigger value="links">关系</TabsTrigger>
          </TabsList>
          <TabsContent value="reading">
            <div className="rich-text">{body}</div>
            {related.length > 0 && (
              <section className="entry-related" aria-labelledby={relatedTitle}>
                <h2 id={relatedTitle}>
                  <Link2 className="size-4" aria-hidden />
                  关联条目
                </h2>
                {edges}
              </section>
            )}
          </TabsContent>
          <TabsContent value="fields">{fields}</TabsContent>
          <TabsContent value="links" className="pt-5">
            {related.length ? edges : <p className="reading-description">暂无结构化关系。</p>}
            <div className="wiki-workbench">{relations}</div>
          </TabsContent>
        </Tabs>
      ) : (
        <div className="entry-editor wiki-workbench grid gap-3">{editor}</div>
      )}
    </article>
  )
}

export function FileReadingPage({ title, folder, format, children, tools }: {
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
