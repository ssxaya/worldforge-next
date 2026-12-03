import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react"
import {
  ArrowUp,
  FileText,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Sparkles,
  X,
} from "lucide-react"
import { Button } from "@/mage-tower/components/ui/button"
import { ScrollArea } from "@/mage-tower/components/ui/scroll-area"
import { Separator } from "@/mage-tower/components/ui/separator"
import { Textarea } from "@/mage-tower/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/mage-tower/components/ui/dialog"
import { api } from '../../api.ts';
import { useWorkspaceRead } from '../workspace-data.ts';
import type { CreationDraft, Quote } from '../hooks/use-creation-chat.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { CollaborationStatus, LiveTaskCard } from './live-collaboration.tsx';
import { pathFor } from '../world.ts';
import { modelProviders } from '../../../../contracts/creation-chat.ts';
export type { Quote };

const ChatTranscript = lazy(() => import('./chat-transcript.tsx'));

export function AssistantDock({
  floating,
  toggleFloating,
  close,
  worldId,
  draft,
  edit,
  send,
  revision,
  navigate,
  removeQuote,
  openFile,
}: {
  floating: boolean
  toggleFloating: () => void
  close: () => void
  worldId: string
  draft: CreationDraft
  edit: (change: Partial<CreationDraft>) => void
  send: (sessionId: string, modelRevision: number, mode?: CreationDraft['mode']) => void
  revision: number
  navigate: (route: string) => void
  removeQuote: (quote: Quote) => void
  openFile: (quote: Quote) => void
}) {
  const { view } = useLiveCollaboration();
  const model = useWorkspaceRead('model-settings', api.modelSettings, true, revision);
  const sessions = view?.sessions ?? [];
  const knownSessions = new Set(view?.tasks.filter(task => task.conversation?.worldId === worldId).map(task => task.sessionId));
  const worldSessions = sessions.filter(session => knownSessions.has(session.id));
  const sessionId = draft.pending?.task.sessionId ?? (draft.sessionId || worldSessions.at(-1)?.id || '');
  const tasks = view?.tasks.filter(task => task.conversation?.worldId === worldId && task.sessionId === sessionId) ?? [];
  const quotes = draft.quotes;
  const locked = draft.busy || Boolean(draft.pending);
  const title = useRef<HTMLHeadingElement>(null)
  const panel = useRef<HTMLElement>(null)
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null)
  const [position, setPosition] = useState<{ x: number; y: number }>()
  const [dragging, setDragging] = useState(false)
  const [firstSend, setFirstSend] = useState(false)
  const composer = useRef<HTMLTextAreaElement>(null)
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

  return (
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
              } as const
              const delta = offset[event.key as keyof typeof offset]
              if (!delta) return
              event.preventDefault()
              moveTo(
                panel.current.offsetLeft + delta[0],
                panel.current.offsetTop + delta[1]
              )
            }}
          >
            AI 协作
          </h2>
        </div>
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
      <Separator />
      <ScrollArea className="assistant-scroll">
        <div className="conversation">
          <CollaborationStatus />
          {!worldId && <p>打开已保存的世界或草案后，可以开始共创。</p>}
          {worldId && <>
            {tasks.length > 0 && <Suspense fallback={<p role="status">正在打开对话…</p>}><ChatTranscript tasks={tasks} /></Suspense>}
            {tasks.map(task => <LiveTaskCard key={task.id} task={task}><button type="button" onClick={() => navigate(pathFor(worldId, 'tasks', task.id))}>在任务页查看</button></LiveTaskCard>)}
          </>}
        </div>
      </ScrollArea>
      <footer className="assistant-footer">
        <div className="composer">
          {quotes.length > 0 && (
            <ul aria-label="已引用的资料" className="quote-list">
              {quotes.map((quote) => (
                <li key={[quote.worldId, quote.resourceId, quote.version, quote.start, quote.end].join(":")}>
                  <FileText className="mt-0.5 size-3.5 shrink-0" />
                  <div className="min-w-0 grow">
                    <button type="button" className="source-link" onClick={() => openFile(quote)}>{quote.path} · v{quote.version}</button>
                    {quote.text && <blockquote>{quote.text}</blockquote>}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`移除 ${quote.path} 的引用`}
                    disabled={locked}
                    onClick={() => removeQuote(quote)}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Textarea
            ref={composer}
            aria-label="向 AI 提问"
            placeholder="向 AI 提问…"
            value={draft.message}
            disabled={locked}
            maxLength={4000}
            onChange={(event) => edit({ message: event.target.value })}
            className="message-box"
          />
          <div className="composer-actions">
            {worldSessions.length > 0 && <select aria-label="共创会话" value={sessionId} disabled={locked} onChange={event => edit({ sessionId: event.target.value })}>
              {worldSessions.map(session => <option key={session.id} value={session.id}>{session.name}</option>)}
            </select>}
            <select aria-label="蓝图应用方式" value={draft.mode} disabled={locked} onChange={event => edit({ mode: event.target.value as CreationDraft['mode'] })}>
              <option value="suggest">仅建议</option><option value="apply">按授权应用</option>
            </select>
            <Button
              size="icon-sm"
              className="send-message"
              disabled={draft.busy || !worldId || !draft.message.trim() || !view || !draft.pending && !model.data?.configured}
              aria-label={draft.pending ? '重试原发送' : '发送给 AI'}
              onClick={() => sessionId || draft.pending ? send(sessionId, model.data?.revision ?? 0) : setFirstSend(true)}
            >
              <ArrowUp />
            </Button>
          </div>
        </div>
        <div className="model-state">
          <span />
          {model.data?.configured ? <>{modelProviders[model.data.provider].label} · {model.data.model} · {model.data.baseUrl}</> : '模型未配置'}
          <Button variant="ghost" size="xs" type="button" onClick={() => navigate(pathFor(worldId, 'settings', 'model'))}>模型连接</Button>
        </div>
        {worldId && model.data?.configured && <p className="wiki-note">发送后，获准读取的蓝图、部分 Wiki 结构、本次引用和近期对话会交给所配置的模型。</p>}
        {model.error && <p role="alert">{model.error} <button type="button" onClick={model.retry}>重新读取</button></p>}
        {draft.error && <p role="alert">{draft.error}{draft.pending && '。可重试同一次发送。'}</p>}
      </footer>
      <Dialog open={firstSend} onOpenChange={setFirstSend}>
        <DialogContent onCloseAutoFocus={event => {
          event.preventDefault();
          if (!composer.current?.disabled) composer.current?.focus();
          else title.current?.focus();
        }}>
          <DialogHeader>
            <DialogTitle>开始世界共创</DialogTitle>
            <DialogDescription>提问与获准读取的蓝图、部分 Wiki 结构及引用会交给当前模型。选择这次如何处理建议，读取与写入仍按会话权限检查。正式创建由你确认。</DialogDescription>
          </DialogHeader>
          <Button variant="ghost" onClick={() => { setFirstSend(false); navigate(pathFor(worldId, 'settings')); }}>查看操作权限、主动性与创作参与度</Button>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setFirstSend(false); send(sessionId, model.data?.revision ?? 0, 'suggest'); }}>仅生成建议</Button>
            <Button onClick={() => { setFirstSend(false); send(sessionId, model.data?.revision ?? 0, 'apply'); }}>按授权应用建议</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  )
}
