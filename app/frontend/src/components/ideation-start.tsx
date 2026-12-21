import { useRef, useState, useEffect } from "react"
import { Button } from "./ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog"

export type IdeationMode = "suggest" | "apply" | "full"

export function IdeationStart({ open, dismiss, restoreFocus, ready, start, bodyDefault, notice, preferredMode, reviewOnly }: {
  open: boolean; dismiss(): void; restoreFocus(): void; ready: boolean; start(mode: IdeationMode, bodyEnabled: boolean): void;
  bodyDefault: boolean; notice?: string;
  preferredMode: "suggest" | "apply"; reviewOnly?: boolean;
}) {
  const [bodyEnabled, setBodyEnabled] = useState(true)
  useEffect(() => { if (open) setBodyEnabled(bodyDefault) }, [open, bodyDefault])
  const preferred = useRef<HTMLButtonElement>(null)
  return <Dialog open={open} onOpenChange={next => { if (!next) dismiss() }}>
    <DialogContent className="ideation-confirm" showCloseButton={false}
      onOpenAutoFocus={event => { if (preferred.current && !preferred.current.disabled) { event.preventDefault(); preferred.current.focus(); } }}
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
      <DialogHeader>
        <DialogTitle>开始构思</DialogTitle>
        <DialogDescription>{reviewOnly ? "完整整理只生成建议，请逐批审阅后采纳。快速构思可选其他授权方式。" : "提问与获准权限，通过交流初始化、创建并完善你的世界观"}</DialogDescription>
      </DialogHeader>
      {notice && <p role="status">{notice}</p>}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={bodyEnabled} onChange={e => setBodyEnabled(e.target.checked)} />同时生成条目正文</label>
      <DialogFooter className="ideation-confirm-actions">
        <Button variant="outline" className="ideation-cancel" onClick={dismiss}>取消</Button>
        <Button ref={preferredMode === "suggest" ? preferred : undefined} variant={reviewOnly ? "default" : "outline"} disabled={!ready} onClick={() => start("suggest", bodyEnabled)}>仅生成建议</Button>
        <Button variant={reviewOnly ? "outline" : "default"} ref={preferredMode === "apply" ? preferred : undefined} disabled={!ready || reviewOnly} onClick={() => start("apply", bodyEnabled)}>按授权应用建议</Button>
        <Button variant="outline" disabled={!ready || reviewOnly} title="允许本世界当前对话持续执行普通操作。受保护内容另行授权。" onClick={() => start("full", bodyEnabled)}>全部授权</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
