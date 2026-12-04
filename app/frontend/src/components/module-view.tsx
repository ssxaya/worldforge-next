import { Settings } from "lucide-react"
import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Textarea } from "@/components/ui/textarea"

export type WorldDraft = { name: string; notes: string }
export type Collaboration = Record<
  "access" | "initiative" | "participation",
  string
>

const preferences = [
  { name: "操作权限", id: "access", values: ["先询问", "只读", "允许修改"] },
  {
    name: "主动性",
    id: "initiative",
    values: ["按需回应", "适度提出建议", "主动提醒"],
  },
  {
    name: "创作参与度",
    id: "participation",
    values: ["提供建议", "协助起草", "深入共创"],
  },
] as const

export function LiveSettingsFrame({ title, children }: { title: string; children: ReactNode }) {
  return <section className="reading-page form-page settings-page">
    <header className="reading-header">
      <div className="reading-kicker"><Settings />设置</div>
      <h1>{title}</h1>
    </header>
    <Separator />
    {children}
  </section>
}

export function DraftPage({
  section,
  draft,
  change,
  save,
  create,
  returnToDraft,
}: {
  section: string
  draft: WorldDraft
  change: (draft: WorldDraft) => void
  save: () => void
  create: () => void
  returnToDraft: string
}) {
  const heading =
    section === "notes" ? "资料" : section === "outline" ? "蓝图" : "创作草案"
  return (
    <section className="reading-page form-page">
      <header className="reading-header">
        <h1>{heading}</h1>
      </header>
      {section === "draft" ? (
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            create()
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="world-name">世界名称</Label>
            <Input
              id="world-name"
              value={draft.name}
              onChange={(event) =>
                change({ ...draft, name: event.target.value })
              }
              placeholder="未命名世界"
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="world-notes">灵感描述</Label>
            <Textarea
              id="world-notes"
              className="min-h-28"
              value={draft.notes}
              onChange={(event) =>
                change({ ...draft, notes: event.target.value })
              }
              placeholder="从一句话或一段设定开始…"
            />
          </div>
          <div className="flex gap-2">
            <Button type="submit">创建世界</Button>
            <Button type="button" variant="outline" onClick={save}>
              保存草案
            </Button>
          </div>
        </form>
      ) : (
        <div className="grid gap-3">
          {section === "outline" && (
            <div className="font-medium">{draft.name || "未命名世界"}</div>
          )}
          <p className="whitespace-pre-wrap text-muted-foreground">
            {draft.notes || "可以先在创作草案中写下灵感。"}
          </p>
          <Button variant="outline" asChild className="justify-self-start">
            <a href={returnToDraft}>返回草案</a>
          </Button>
        </div>
      )}
    </section>
  )
}

export function SettingsPage({
  values,
  change,
  save,
  reset,
}: {
  values: Collaboration
  change: (values: Collaboration) => void
  save: () => void
  reset: () => void
}) {
  return (
    <section className="reading-page form-page">
      <header className="reading-header">
        <div className="reading-kicker">
          <Settings />
          设置
        </div>
        <h1>协作设置</h1>
      </header>
      <Separator />
      <form
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        {preferences.map((preference) => (
          <div key={preference.id} className="preference-row">
            <Label htmlFor={preference.id}>{preference.name}</Label>
            <Select
              value={values[preference.id]}
              onValueChange={(value) =>
                change({ ...values, [preference.id]: value })
              }
            >
              <SelectTrigger id={preference.id} className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {preference.values.map((value) => (
                  <SelectItem value={value} key={value}>
                    {value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
        <div className="mt-5 flex gap-2">
          <Button type="submit">保存设置</Button>
          <Button type="button" variant="outline" onClick={reset}>
            取消
          </Button>
        </div>
      </form>
    </section>
  )
}
