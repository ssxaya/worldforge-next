import { Button } from "./ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog"

export type IdeationMode = "suggest" | "apply" | "full"

export function IdeationStart({ open, dismiss, restoreFocus, ready, start }: {
  open: boolean; dismiss(): void; restoreFocus(): void; ready: boolean; start(mode: IdeationMode): void
}) {
  return <Dialog open={open} onOpenChange={next => { if (!next) dismiss() }}>
    <DialogContent className="ideation-confirm" showCloseButton={false} onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
      <DialogHeader>
        <DialogTitle>开始构思</DialogTitle>
        <DialogDescription>提问与获准权限，通过交流初始化、创建并完善你的世界观</DialogDescription>
      </DialogHeader>
      <DialogFooter className="ideation-confirm-actions">
        <Button variant="outline" className="ideation-cancel" onClick={dismiss}>取消</Button>
        <Button variant="outline" disabled={!ready} onClick={() => start("suggest")}>仅生成建议</Button>
        <Button disabled={!ready} onClick={() => start("apply")}>按授权应用建议</Button>
        <Button variant="outline" disabled={!ready} title="允许本世界当前对话持续执行普通操作。受保护内容另行授权。" onClick={() => start("full")}>全部授权</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
