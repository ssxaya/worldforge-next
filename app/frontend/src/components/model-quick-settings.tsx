import { useEffect, useRef, useState } from "react"
import { ChevronDown, Settings2 } from "lucide-react"
import type { ModelSettings } from "../../../contracts/creation-chat"
import { api } from "../api"
import { useComposerAnchor } from "../hooks/use-composer-anchor"
import { useLiveCollaboration } from "../hooks/use-collaboration"
import { errorText } from "../workspace-data"
import { configuredModels, rememberConfiguredModel } from "../model-history"
import { PolicyForm } from "./policy-form"
import { EffortSelect } from "./effort-select"
import { SettingsSelect } from "./settings-select"
import { operationLabels } from "./task-permission"
import { Button } from "./ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover"

export function ModelQuickSettings({ current, sessionId, worldId, changed, openSettings, locked }: {
  current?: ModelSettings; sessionId: string; worldId: string
  changed(): void; openSettings(): void; locked: boolean
}) {
  const { view, act } = useLiveCollaboration()
  const session = view?.sessions.find(item => item.id === sessionId)
  const policy = session?.policy ?? view?.defaults
  const grants = session?.operationGrants?.[worldId]
  const full = session?.fullWorldGrants?.includes(worldId) ?? false
  const [open, setOpen] = useState(false)
  const [catalog, setCatalog] = useState<{ revision: number; models: string[]; levels?: ModelSettings["effortLevels"]; warning?: string }>()
  const { configured, provider, baseUrl, revision, usesApiKey } = current ?? {}
  useEffect(() => {
    if (!open || !configured || !provider || !baseUrl || revision === undefined) return
    const controller = new AbortController()
    const { signal } = controller
    async function load(input: Parameters<typeof api.modelCatalog>[0]) {
      try {
        const data = await api.modelCatalog(input, signal)
        if (signal.aborted) return
        const updated = await api.modelSettings()
        if (signal.aborted || updated.revision !== revision) return
        setCatalog({ revision: updated.revision, models: data.models.map(item => item.id), levels: updated.effortLevels,
          warning: data.warning ? "当前显示已缓存的型号" : undefined })
      } catch {
        if (!signal.aborted) setCatalog({ revision: input.expectedRevision, models: [], levels: current?.effortLevels, warning: "未能获取最新型号" })
      }
    }
    void load({ provider, baseUrl, expectedRevision: revision, ...(!usesApiKey ? { noApiKey: true } : {}) })
    return () => controller.abort()
  }, [open, configured, provider, baseUrl, revision, usesApiKey])
  const list = catalog?.revision === revision ? catalog : undefined
  const candidates = current ? [...new Set([...configuredModels(current), ...list?.models ?? []])] : []
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const { trigger, measure, placement } = useComposerAnchor()
  const card = useRef<HTMLDivElement>(null)
  async function save(model: string, effortMode: ModelSettings["effortMode"]) {
    if (!current || locked || busy) return
    setBusy(true); setError(""); setNotice("")
    try {
      const updated = await api.saveModelSettings({ provider: current.provider, baseUrl: current.baseUrl, model,
        effortMode, expectedRevision: current.revision, ...(current.usesApiKey ? {} : { noApiKey: true }) })
      rememberConfiguredModel(current)
      rememberConfiguredModel(updated)
      changed()
    } catch (cause) {
      setError(errorText(cause))
      changed()
    } finally { setBusy(false) }
  }
  return <Popover open={open} onOpenChange={value => {
    setOpen(value)
    if (value) { measure(); setError(""); setNotice(""); }
  }}>
    <PopoverTrigger asChild>
      <Button ref={trigger} className="assistant-model-trigger" type="button" size="sm" variant="ghost" title={current?.configured ? '默认模型 · ' + current.model : '模型未配置'} onKeyDown={event => {
        if (event.key === "Tab" && !event.shiftKey && open) {
          const first = card.current?.querySelector<HTMLElement>("button:not([disabled]), summary")
          if (first) { event.preventDefault(); first.focus() }
        }
      }}>
        <span>{current?.configured ? current.model : "模型未配置"}</span><ChevronDown />
      </Button>
    </PopoverTrigger>
    <PopoverContent ref={card} align="start" {...placement} collisionPadding={10} className="assistant-model-card" aria-label="模型快捷设置"
      onOpenAutoFocus={event => event.preventDefault()}>
      {current?.configured && <>
        <SettingsSelect label="默认模型" accessibleLabel="切换默认模型" value={current.model}
          disabled={locked || busy || candidates.length < 2}
          options={candidates.map(value => ({ value, label: value }))}
          onChange={name => void save(name, current.effortMode === "default" ? "default" : "auto")} />
        <EffortSelect label="推理强度" value={current.effortMode ?? "auto"} disabled={locked || busy}
          levels={list ? list.levels : current.effortLevels} change={mode => void save(current.model, mode)} />
        {list?.warning && <small role="status">{list.warning}</small>}
      </>}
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
            setNotice("已撤销本世界的持续授权。未完成任务将在下一次读取或写入前重新核对。")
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
