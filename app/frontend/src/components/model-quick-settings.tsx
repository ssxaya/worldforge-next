import { useRef, useState } from "react"
import { ChevronDown, Settings2 } from "lucide-react"
import type { ModelSettings } from "../../../contracts/creation-chat"
import { api } from "../api"
import { useLiveCollaboration } from "../hooks/use-collaboration"
import { errorText } from "../workspace-data"
import { configuredModels, rememberConfiguredModel } from "../model-history"
import { PolicyForm } from "./policy-form"
import { SettingsSelect } from "./settings-select"
import { operationLabels } from "./task-permission"
import { Button } from "./ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover"

export function ModelQuickSettings({ current, sessionId, worldId, mode, setMode, changed, openSettings, locked }: {
  current?: ModelSettings; sessionId: string; worldId: string; mode: "suggest" | "apply"; setMode(mode: "suggest" | "apply"): void
  changed(): void; openSettings(): void; locked: boolean
}) {
  const { view, act } = useLiveCollaboration()
  const session = view?.sessions.find(item => item.id === sessionId)
  const policy = session?.policy ?? view?.defaults
  const grants = session?.operationGrants?.[worldId]
  const full = session?.fullWorldGrants?.includes(worldId) ?? false
  const candidates = current ? configuredModels(current) : []
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const card = useRef<HTMLDivElement>(null)
  return <Popover open={open} onOpenChange={value => {
    setOpen(value)
    if (value) { setError(""); setNotice(""); }
  }}>
    <PopoverTrigger asChild>
      <Button className="assistant-model-trigger" type="button" size="sm" variant="ghost" title={current?.model} onKeyDown={event => {
        if (event.key === "Tab" && !event.shiftKey && open) {
          const first = card.current?.querySelector<HTMLElement>("button:not([disabled]), summary")
          if (first) { event.preventDefault(); first.focus() }
        }
      }}>
        <span>{current?.configured ? current.model : "模型未配置"}</span><ChevronDown />
      </Button>
    </PopoverTrigger>
    <PopoverContent ref={card} className="assistant-model-card" aria-label="模型快捷设置"
      onOpenAutoFocus={event => event.preventDefault()}
      onInteractOutside={event => event.preventDefault()}>
      {current?.configured && candidates.length === 1 && <div className="assistant-current-model">
        <span>模型</span><strong>{current.model}</strong>
      </div>}
      {current?.configured && candidates.length > 1 && <SettingsSelect label="模型" value={current.model} disabled={locked || busy}
        options={candidates.map(value => ({ value, label: value }))}
        onChange={async name => {
        if (name === current.model || busy) return
        setBusy(true); setError(""); setNotice("")
        try {
          const updated = await api.saveModelSettings({ provider: current.provider, baseUrl: current.baseUrl, model: name.trim(),
            expectedRevision: current.revision, ...(current.usesApiKey ? {} : { noApiKey: true }) })
          rememberConfiguredModel(current)
          rememberConfiguredModel(updated)
          changed(); setNotice("已切换默认型号。")
        } catch (cause) { setError(errorText(cause)) }
        finally { setBusy(false) }
      }} />}
      <SettingsSelect label="蓝图应用方式" value={mode} disabled={locked}
        options={[{ value: "suggest", label: "仅建议" }, { value: "apply", label: "按授权应用" }]}
        onChange={value => setMode(value === "apply" ? "apply" : "suggest")} />
      {policy && <details className="assistant-model-preferences"><summary>{session ? "对话偏好" : "新对话默认偏好"}</summary>
      <PolicyForm key={sessionId} workbench compact policy={policy} busy={busy || locked} save={async (next, expectedVersion) => {
        setBusy(true); setError(""); setNotice("")
        try {
          const result = await act({ type: "policy.update", sessionId: session?.id, policy: next, expectedVersion })
          setNotice("协作设置已保存。")
          return session ? result.sessions.find(item => item.id === session.id)?.policy : result.defaults
        } catch (cause) { setError(errorText(cause)) }
        finally { setBusy(false) }
      }} /></details>}
      {session && (full || Boolean(grants?.length)) && <div className="assistant-grant-row">
        <span>{full ? "本对话已全部授权" : `已授权${grants?.map(operation => operationLabels[operation]).join("、")}`}</span>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={async () => {
          setBusy(true); setError(""); setNotice("")
          try {
            await act({ type: "session.clear-operation-grants", id: session.id, worldId })
            setNotice("已撤销本世界后续新任务的持续授权。")
          } catch (cause) { setError(errorText(cause)) }
          finally { setBusy(false) }
        }}>撤销授权</Button>
      </div>}
      {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
      <Button variant="ghost" size="sm" className="assistant-model-settings-link" onClick={() => { setOpen(false); openSettings() }}>
        <Settings2 />模型连接
      </Button>
    </PopoverContent>
  </Popover>
}
