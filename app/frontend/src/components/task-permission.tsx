import { useState } from "react"
import { ChevronDown, ShieldCheck } from "lucide-react"
import type { AgentAction, AgentTask } from "../../../contracts/collaboration"
import { useLiveCollaboration } from "../hooks/use-collaboration"
import { errorText } from "../workspace-data"
import { Button } from "./ui/button"
import { Card, CardContent, CardHeader } from "./ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible"

export const operationLabels = { read: "读取", create: "创建", modify: "修改", delete: "删除", save: "保存", apply: "应用成果" }
const targetNames = { object: "条目", field: "字段", resource: "资料", definition: "字段定义" }
const purpose = { read: "用来核对当前设定与材料", create: "把建议加入世界", modify: "更新已有设定", delete: "移除拟删除的内容", save: "将本次修改保存到世界", apply: "让已核对的修改生效" }

export function TaskPermission({ task, inChat = false }: { task: AgentTask; inChat?: boolean }) {
  const { act } = useLiveCollaboration()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [limit,setLimit] = useState(100)
  const [expanded, setExpanded] = useState(false)
  if (!["waiting", "blocked", "interrupted"].includes(task.status) || !task.needed.length) return null
  const blocked = task.status === 'blocked' || task.needed.some(item => !item.protection && task.policy?.permissions[item.operation] === 'deny')
  const allowed = task.needed.find(item => item.sessionEligible && task.policy?.permissions[item.operation] !== 'deny')?.operation
  const control = async (action: AgentAction) => {
    setBusy(true)
    setError("")
    try { await act(action) }
    catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  const review=task.worldAgent?.executor==='agents-sdk-v1'&&task.worldAgent.review?task.worldAgent:undefined
  const base = { id: task.id, expectedVersion: task.version }
  const previewCount = 3
  const detailed = task.needed.length > previewCount
  const rows = [...task.needed].sort((left, right) => Number(Boolean(right.protection)) - Number(Boolean(left.protection)))
  const sources = new Map(task.conversation?.quotes.map(q => [q.resourceId,q]))
  function row({ key, operation, target, label, protection }: AgentTask["needed"][number]) {
    const source = target && sources.get(target.id)
    const name = label === undefined ? target && targetNames[target.kind] : target?.kind === "resource" ? label.split("/").at(-1) : label
    const reason = protection ? "该内容受保护，需单独确认。" : task.policy?.permissions[operation] === "deny" ? `${purpose[operation]}。当前设置禁止，需为本任务单独确认。` : purpose[operation]
    return <li key={key}><strong>{operationLabels[operation]}{name && `「${name}」`}{source && ` 第 ${source.version} 版`}</strong><span>{reason}</span></li>
  }
  return <Card size="sm" className="permission-card" data-task-id={inChat ? task.id : undefined}>
    <CardHeader className="permission-header">
      <ShieldCheck aria-hidden /><h3>{inChat ? "等待授权" : "请求操作"}</h3><span>{rows.length} 项操作</span>
    </CardHeader>
    <CardContent className="permission-content">
      {review?.review && <>
        <p>{task.step}。不授权会保留其余已处理的结果。</p>
        {review.review.waiting.length>1 && <details><summary>缩小本轮范围</summary>
          {review.review.waiting.map(i=><Button key={i} size="xs" variant="outline" disabled={busy}
            onClick={()=>void control({...base,type:'task.exclude-source',resourceId:review.request.sources[i]!.resourceId})}>
            排除第 {i+1} 份</Button>)}
        </details>}
      </>}
      <Collapsible open={expanded} onOpenChange={setExpanded}>
        <ul>{rows.slice(0, previewCount).map(row)}</ul>
        {detailed && <>
          <CollapsibleContent className="permission-extra"><ul>{expanded && rows.slice(previewCount,limit).map(row)}</ul>{limit < rows.length && <Button size="sm" variant="ghost" onClick={() => setLimit(limit+100)}>再显示 100 项</Button>}</CollapsibleContent>
          <CollapsibleTrigger asChild><Button className="permission-disclosure" size="sm" variant="ghost">
            <ChevronDown />{expanded ? "收起详情" : `展开全部（另有 ${rows.length - previewCount} 项）`}
          </Button></CollapsibleTrigger>
        </>}
      </Collapsible>
      {error && <p role="alert">{error}</p>}
      <div className="permission-actions">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void control({ ...base, type: "task.reject" })}>不授权</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void control({ ...base, type: "task.approve" })}>
          {blocked && task.wikiEdit ? '仅本次例外授权' : '仅本次'}
        </Button>
        {allowed && <Button size="sm" disabled={busy} onClick={() => void control({ ...base, type: "task.allow-operation", operation: allowed })}>本对话允许{operationLabels[allowed]}</Button>}
      </div>
    </CardContent>
  </Card>
}
