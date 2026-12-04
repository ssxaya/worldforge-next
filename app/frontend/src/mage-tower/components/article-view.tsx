import { useId, type ReactNode } from "react"
import { BookOpenText, Link2 } from "lucide-react"
import { Badge } from "./ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs"

export function ArticleHeader({ section, title, kind, location }: {
  section: string; title: string; kind?: string; location?: string
}) {
  return (
    <header className="reading-header">
      <div className="reading-kicker"><BookOpenText aria-hidden /> {section}</div>
      <h1>{title}</h1>
      {(kind || location) && <div className="entry-meta">
        {kind && <Badge variant="secondary">{kind}</Badge>}
        {location && <span>{location}</span>}
      </div>}
    </header>
  )
}

export function RelatedEntries({ children }: { children: ReactNode }) {
  const title = useId()
  return (
    <section className="entry-related" aria-labelledby={title}>
      <h2 id={title}><Link2 className="size-4" aria-hidden />关联条目</h2>
      {children}
    </section>
  )
}

export function ReadingTabs({ value, onChange, body, fields, relations, related }: {
  value: string; onChange(value: string): void;
  body: ReactNode; fields: ReactNode; relations: ReactNode; related: ReactNode;
}) {
  return (
    <Tabs value={value} onValueChange={onChange} className="gap-0">
      <TabsList variant="line" aria-label="条目视图" className="entry-tabs">
        <TabsTrigger value="reading">正文</TabsTrigger>
        <TabsTrigger value="fields">字段</TabsTrigger>
        <TabsTrigger value="links">关系</TabsTrigger>
      </TabsList>
      <TabsContent value="reading">{body}{related}</TabsContent>
      <TabsContent value="fields">{fields}</TabsContent>
      <TabsContent value="links" className="workbench-entry-relations">{relations}</TabsContent>
    </Tabs>
  )
}
