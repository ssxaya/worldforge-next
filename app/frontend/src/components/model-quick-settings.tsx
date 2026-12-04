import { useState } from "react"
import { ChevronDown } from "lucide-react"
import type { ModelSettings } from "../../../contracts/creation-chat"
import { api } from "../api"
import { useLiveCollaboration } from "../hooks/use-collaboration"
import { errorText } from "../workspace-data"
import { configuredModels, rememberConfiguredModel } from "../model-history"
import { PolicyForm } from "./policy-form"
import { SettingsSelect } from "./settings-select"
import { operationLabels } from "./task-permission"
import { Button } from "./ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog"
import { Input } from "./ui/input"

export function ModelQuickSettings({ current, sessionId, worldId, mode, setMode, changed, openSettings, locked }: {
  current?: ModelSettings; sessionId: string; worldId: string; mode: "suggest" | "apply"; setMode(mode: "suggest" | "apply"): void
  changed(): void; openSettings(): void; locked: boolean
}) {
  const { view, act } = useLiveCollaboration()
  const session = view?.sessions.find(item => item.id === sessionId)
  const policy = session?.policy ?? view?.defaults
  const grants = session?.operationGrants?.[worldId]
  const candidates = current ? configuredModels(current) : []
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  return <Dialog open={open} onOpenChange={value => {
    setOpen(value)
    if (value) { setName(current?.model ?? ""); setError(""); setNotice(""); }
  }}>
    <DialogTrigger asChild>
      <Button className="assistant-model-trigger" type="button" size="sm" variant="ghost" title={current?.model}>
        <span>{current?.configured ? current.model : "模型未配置"}</span><ChevronDown />
      </Button>
    </DialogTrigger>
    <DialogContent className="assistant-model-card">
      <DialogHeader>
        <DialogTitle>{current?.configured ? current.model : "模型与协作"}</DialogTitle>
        <DialogDescription>{session ? "协作设置作用于当前对话。" : "尚无对话，协作设置用作新对话默认值。"}</DialogDescription>
      </DialogHeader>
      {current?.configured && <form className="grid gap-2" onSubmit={async event => {
        event.preventDefault()
        if (!name.trim() || busy) return
        setBusy(true); setError(""); setNotice("")
        try {
          const updated = await api.saveModelSettings({ provider: current.provider, baseUrl: current.baseUrl, model: name.trim(),
            expectedRevision: current.revision, ...(current.usesApiKey ? {} : { noApiKey: true }) })
          rememberConfiguredModel(current)
          rememberConfiguredModel(updated)
          changed(); setNotice("已切换默认型号。")
        } catch (cause) { setError(errorText(cause)) }
        finally { setBusy(false) }
      }}>
        {candidates.length > 1 && <SettingsSelect label="已配置过的型号" value={candidates.includes(name) ? name : ""} onChange={setName} disabled={locked || busy}
          options={[{ value: "", label: "选择型号", disabled: true }, ...candidates.map(value => ({ value, label: value }))]} />}
        <label className="grid gap-2">模型 ID
          <Input value={name} maxLength={200} disabled={locked || busy} onChange={event => setName(event.target.value)} />
        </label>
        <p className="settings-help">填写当前服务支持的模型 ID。切换对本机后续请求生效，继续旧任务仍需原型号。</p>
        <Button size="sm" variant="outline" disabled={locked || busy || !name.trim() || name.trim() === current.model}>切换型号</Button>
      </form>}
      <SettingsSelect label="蓝图应用方式" value={mode} disabled={locked}
        options={[{ value: "suggest", label: "仅建议" }, { value: "apply", label: "按授权应用" }]}
        onChange={value => setMode(value === "apply" ? "apply" : "suggest")} />
      {policy && <PolicyForm key={sessionId} workbench policy={policy} busy={busy || locked} save={async (next, expectedVersion) => {
        setBusy(true); setError(""); setNotice("")
        try {
          const result = await act({ type: "policy.update", sessionId: session?.id, policy: next, expectedVersion })
          setNotice("协作设置已保存。")
          return session ? result.sessions.find(item => item.id === session.id)?.policy : result.defaults
        } catch (cause) { setError(errorText(cause)) }
        finally { setBusy(false) }
      }} />}
      {session && Boolean(grants?.length) && <div>
        <p className="settings-help">本世界对话已允许：{grants?.map(operation => operationLabels[operation]).join("、")}</p>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={async () => {
          setBusy(true); setError(""); setNotice("")
          try {
            await act({ type: "session.clear-operation-grants", id: session.id, worldId })
            setNotice("已撤销后续新任务的同类授权。")
          } catch (cause) { setError(errorText(cause)) }
          finally { setBusy(false) }
        }}>撤销同类授权</Button>
      </div>}
      {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
      <Button variant="ghost" size="sm" onClick={() => { setOpen(false); openSettings() }}>打开完整连接设置</Button>
    </DialogContent>
  </Dialog>
}
