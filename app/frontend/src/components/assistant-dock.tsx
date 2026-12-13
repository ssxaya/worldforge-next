import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react"
import {
  ArrowUp,
  FileText,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Paperclip,
  Sparkles,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { Textarea } from "@/components/ui/textarea"
import { proposedText, sourceIds, sources, type SourceId } from "@/world"

export type Quote = { source: SourceId; text: string }

export function AssistantDock({
  isSample,
  floating,
  toggleFloating,
  close,
  message,
  changeMessage,
  quotes,
  quoteFile,
  removeQuote,
  openFile,
}: {
  isSample: boolean
  floating: boolean
  toggleFloating: () => void
  close: () => void
  message: string
  changeMessage: (message: string) => void
  quotes: Quote[]
  quoteFile: (source: SourceId) => void
  removeQuote: (quote: Quote) => void
  openFile: () => void
}) {
  return <AssistantFrame floating={floating} toggleFloating={toggleFloating} close={close}>
      <ScrollArea className="assistant-scroll">
        {isSample ? (
          <div className="conversation">
            <div className="chat-caption">
              <Separator />
              <span>示例对话</span>
              <Separator />
            </div>
            <div className="prompt-bubble">
              根据值夜手记，补一下星钟异常时的校准规则。
            </div>
            <Button
              onClick={openFile}
              variant="ghost"
              size="xs"
              className="source-link"
            >
              <FileText />
              {sources.night.name}
            </Button>
            <div className="reply-header">
              <span>
                <Sparkles />
              </span>
              WorldForge
            </div>
            <p className="assistant-reply">
              我找到了阴天和铜环停转两种情况，可以补进「报时与校准」。
            </p>
            <Dialog>
              <Card size="sm" className="suggestion-card">
                <CardHeader>
                  <CardTitle>
                    <FileText />
                    星钟室 · 正文
                  </CardTitle>
                </CardHeader>
                <CardContent>补充读数异常时的处理步骤</CardContent>
                <CardFooter>
                  <DialogTrigger asChild>
                    <Button variant="outline" size="sm">
                      查看预览
                    </Button>
                  </DialogTrigger>
                </CardFooter>
              </Card>
              <DialogContent showCloseButton={false}>
                <DialogHeader>
                  <DialogTitle>星钟室 · 报时与校准</DialogTitle>
                  <DialogDescription>示例修改建议</DialogDescription>
                </DialogHeader>
                <p className="text-sm leading-7 text-foreground">
                  {proposedText}
                </p>
                <DialogClose asChild>
                  <Button variant="outline" className="justify-self-end">
                    关闭预览
                  </Button>
                </DialogClose>
              </DialogContent>
            </Dialog>
          </div>
        ) : (
          <p className="conversation text-sm text-muted-foreground">
            这个世界还没有协作记录。
          </p>
        )}
      </ScrollArea>
      <footer className="assistant-footer">
        <div className="composer">
          {quotes.length > 0 && (
            <ul aria-label="已引用的资料" className="quote-list">
              {quotes.map((quote) => (
                <li key={`${quote.source}:${quote.text}`}>
                  <FileText className="mt-0.5 size-3.5 shrink-0" />
                  <div className="min-w-0 grow">
                    <strong>{sources[quote.source].name}</strong>
                    {quote.text && <blockquote>{quote.text}</blockquote>}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`移除 ${sources[quote.source].name} 的引用`}
                    onClick={() => removeQuote(quote)}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Textarea
            aria-label="向 AI 提问"
            placeholder="向 AI 提问…"
            value={message}
            onChange={(event) => changeMessage(event.target.value)}
            className="message-box"
          />
          <div className="composer-actions">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="引用文件"
                  disabled={!isSample}
                >
                  <Paperclip />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" sideOffset={8}>
                {sourceIds.map((id) => (
                  <DropdownMenuItem key={id} onSelect={() => quoteFile(id)}>
                    <FileText />
                    {sources[id].name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              size="icon-sm"
              className="send-message"
              disabled
              aria-label="发送（模型未连接）"
            >
              <ArrowUp />
            </Button>
          </div>
        </div>
        <div className="model-state">
          <span />
          模型未连接
        </div>
      </footer>
  </AssistantFrame>
}

export function AssistantFrame({ floating, toggleFloating, close, children, sessionControl }: {
  sessionControl?: ReactNode
  floating: boolean
  toggleFloating(): void
  close(): void
  children: ReactNode
}) {
  const title = useRef<HTMLHeadingElement>(null)
  const panel = useRef<HTMLElement>(null)
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null)
  const [position, setPosition] = useState<{ x: number; y: number }>()
  const [dragging, setDragging] = useState(false)
  useEffect(() => {
    title.current?.focus()
  }, [])

  function moveTo(x: number, y: number) {
    const window = panel.current
    const bounds = window?.parentElement
    if (!window || !bounds) return
    setPosition({
      x: Math.max(8, Math.min(x, bounds.clientWidth - window.offsetWidth - 8)),
      y: Math.max(
        8,
        Math.min(y, bounds.clientHeight - window.offsetHeight - 8)
      ),
    })
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return
    drag.current = null
    setDragging(false)
  }

  const [size, setSize] = useState<{ width: number; height: number }>()
  function measure() {
    const el = panel.current!
    return { x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }
  }
  const resize = useRef<{ pointer: number; x: number; y: number; box: ReturnType<typeof measure> } | null>(null)
  function fit(edge: string, box: ReturnType<typeof measure>, dx: number, dy: number) {
    const grid = panel.current?.parentElement
    if (!grid) return
    if (edge === "divider") {
      const main = grid.querySelector(".workspace-main")
      const max = box.width + (main?.clientWidth ?? 0) - 272
      grid.style.setProperty("--dock-size", `${Math.min(max, Math.max(292, box.width - dx)) + 8}px`)
      return
    }
    const right = box.x + box.width
    const bottom = box.y + box.height
    const x = edge.includes("w") ? Math.max(8, Math.min(right - 310, box.x + dx)) : box.x
    const y = edge.includes("n") ? Math.max(8, Math.min(bottom - 350, box.y + dy)) : box.y
    const endX = edge.includes("e") ? Math.min(grid.clientWidth - 8, Math.max(x + 310, right + dx)) : right
    const endY = edge.includes("s") ? Math.min(grid.clientHeight - 8, Math.max(y + 350, bottom + dy)) : bottom
    setPosition({ x, y })
    setSize({ width: endX - x, height: endY - y })
  }

  function handle(edge: string) {
    const divider = edge === "divider"
    const vertical = divider || edge === "w" || edge === "e"
    const label = divider ? "调整编辑区与对话区宽度" : vertical ? "调整浮窗宽度" : "调整浮窗高度"
    return <div key={edge} className={divider ? "assistant-divider" : "assistant-resize"} data-edge={edge}
      role={edge.length === 2 ? undefined : "separator"} tabIndex={divider || edge === "w" || edge === "s" ? 0 : undefined}
      aria-orientation={edge.length === 2 ? undefined : vertical ? "vertical" : "horizontal"}
      aria-label={edge.length === 2 ? undefined : label} aria-controls="assistant-dock"
      title="拖动调整大小，双击还原"
      onDoubleClick={() => {
        if (divider) panel.current?.parentElement?.style.removeProperty("--dock-size")
        else { setPosition(undefined); setSize(undefined) }
      }}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return
        event.preventDefault()
        resize.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, box: measure() }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={event => {
        const start = resize.current
        if (start?.pointer === event.pointerId && event.currentTarget.hasPointerCapture(event.pointerId))
          fit(edge, start.box, event.clientX - start.x, event.clientY - start.y)
      }}
      onLostPointerCapture={() => { resize.current = null }}
      onKeyDown={event => {
        const step = vertical ? { ArrowLeft: -16, ArrowRight: 16 }[event.key] : { ArrowUp: -16, ArrowDown: 16 }[event.key]
        if (!step) return
        event.preventDefault()
        fit(edge, measure(), vertical ? step : 0, vertical ? 0 : step)
      }} />
  }

  return <>
    {!floating && handle("divider")}
    <aside
      ref={panel}
      className="assistant-dock"
      id="assistant-dock"
      data-floating={floating || undefined}
      data-dragging={dragging || undefined}
      style={
        floating && position
          ? ({
              "--floating-left": `${position.x}px`,
              "--floating-top": `${position.y}px`,
              "--panel-width": size && `${size.width}px`,
              "--panel-height": size && `${size.height}px`,
            } as CSSProperties)
          : undefined
      }
      aria-labelledby="assistant-title"
    >
      <header className="assistant-header">
        <div
          className="assistant-titlebar"
          title={floating ? "拖动浮窗" : undefined}
          onPointerDown={(event) => {
            if (
              !floating ||
              !event.isPrimary ||
              event.button !== 0 ||
              !panel.current
            )
              return
            drag.current = {
              pointer: event.pointerId,
              x: event.clientX - panel.current.offsetLeft,
              y: event.clientY - panel.current.offsetTop,
            }
            event.currentTarget.setPointerCapture(event.pointerId)
            title.current?.focus({ preventScroll: true })
            setDragging(true)
          }}
          onPointerMove={(event) => {
            const gesture = drag.current
            if (gesture?.pointer === event.pointerId) {
              moveTo(event.clientX - gesture.x, event.clientY - gesture.y)
            }
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        >
          <Sparkles aria-hidden className="size-4 text-primary" />
          <h2
            id="assistant-title"
            ref={title}
            tabIndex={floating ? 0 : -1}
            aria-keyshortcuts={
              floating ? "ArrowLeft ArrowRight ArrowUp ArrowDown" : undefined
            }
            className="grow text-sm font-semibold"
            onKeyDown={(event) => {
              if (!floating || !panel.current) return
              const step = 24
              const offset = {
                ArrowLeft: [-step, 0],
                ArrowRight: [step, 0],
                ArrowUp: [0, -step],
                ArrowDown: [0, step],
              }[event.key]
              if (!offset) return
              event.preventDefault()
              moveTo(
                panel.current.offsetLeft + offset[0],
                panel.current.offsetTop + offset[1]
              )
            }}
          >
            AI 协作
          </h2>
        </div>
        {sessionControl}
        <Button
          className="assistant-mode"
          variant="ghost"
          size="icon-sm"
          aria-label={floating ? "停靠 AI 面板" : "浮动 AI 面板"}
          title={floating ? "停靠到右侧" : "切换为可拖动浮窗"}
          onClick={toggleFloating}
        >
          {floating ? <Minimize2 /> : <Maximize2 />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="收起 AI"
          onClick={close}
        >
          <PanelRightClose />
        </Button>
      </header>
      {children}
      {floating && ["n", "s", "w", "e", "nw", "ne", "sw", "se"].map(handle)}
    </aside>
  </>
}
