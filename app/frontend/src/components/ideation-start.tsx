import type { ReactNode } from "react"
import { Button } from "./ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog"
import type { CreationRequest } from "../../../contracts/creation-chat"

export type IdeationMode = CreationRequest["mode"]

export function IdeationStart({ open, dismiss, restoreFocus, notes, materials, model, ready, status, start }: {
  open: boolean; dismiss(): void; restoreFocus(): void; notes: boolean; materials: string[]
  model?: string; ready: boolean; status: ReactNode; start(mode: IdeationMode): void
}) {
  return <Dialog open={open} onOpenChange={next => { if (!next) dismiss() }}>
    <DialogContent onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
      <DialogHeader>
        <DialogTitle>开始构思</DialogTitle>
        <DialogDescription>确认后会保存当前草案，并在右侧开始分析。资料和操作仍按对话权限检查，正式创建由你确认。</DialogDescription>
      </DialogHeader>
      <div className="ideation-materials">
        <h3>本轮要用的材料</h3>
        <ul>
          {notes && <li>草案灵感 · 理解你想构建的世界</li>}
          {materials.map((name, index) => <li key={index}>{name} · 核对旧稿里的设定</li>)}
          {!notes && !materials.length && <li>从目前的世界名和空白草案开始</li>}
          <li>当前世界中获准的条目与字段 · 对照已有设定</li>
        </ul>
      </div>
      {status}
      <p className="reading-description">{model ? `本轮模型：${model}` : "请先在设置的「模型连接」中配置模型。"}</p>
      <DialogFooter>
        <Button variant="ghost" onClick={dismiss}>取消</Button>
        <Button variant="outline" disabled={!ready} onClick={() => start("suggest")}>仅生成建议</Button>
        <Button disabled={!ready} onClick={() => start("apply")}>按授权应用建议</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
