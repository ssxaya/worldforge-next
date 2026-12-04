import type { ReactNode } from "react"
import { Settings } from "lucide-react"
import { Separator } from "./ui/separator"

export function DraftPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="reading-page form-page">
      <header className="reading-header">
        <h1>{title}</h1>
      </header>
      {children}
    </section>
  )
}

export function SettingsPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="reading-page form-page settings-page" aria-label={title}>
      <header className="reading-header">
        <div className="reading-kicker">
          <Settings />
          设置
        </div>
        <h1>{title}</h1>
      </header>
      <Separator />
      {children}
    </section>
  )
}
