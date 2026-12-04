import { AssistantFrame } from './assistant-dock.tsx';
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react"
import {
  ArrowUp,
  FileText,
  Paperclip,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { api } from '../api.ts';
import { useWorkspaceRead } from '../workspace-data.ts';
import type { CreationDraft, Quote } from '../hooks/use-creation-chat.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { CollaborationStatus, LiveTaskCard } from './live-collaboration.tsx';
import { pathFor } from '../world.ts';
import { modelProviders } from '../../../contracts/creation-chat.ts';
import type { Resource } from '../../../contracts/workspace.ts';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select"
export type { Quote };

const ChatTranscript = lazy(() => import('./chat-transcript.tsx'));

export function LiveAssistantDock({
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
  files,
  quoteFile,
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
  files: Resource[]
  quoteFile: (quote: Quote) => void
}) {
  const { view } = useLiveCollaboration();
  const model = useWorkspaceRead('model-settings', api.modelSettings, true, revision);
  const sessions = view?.sessions ?? [];
  const knownSessions = new Set(view?.tasks.filter(task => task.conversation?.worldId === worldId).map(task => task.sessionId));
  const occupied = new Set(view?.tasks.map(task => task.sessionId));
  const worldSessions = sessions.filter(session => knownSessions.has(session.id) || !occupied.has(session.id));
  const sessionId = draft.pending?.task.sessionId ?? (draft.sessionId || sessions.findLast(session => knownSessions.has(session.id))?.id || '');
  const tasks = view?.tasks.filter(task => task.conversation?.worldId === worldId && task.sessionId === sessionId) ?? [];
  const quotes = draft.quotes;
  const locked = draft.busy || Boolean(draft.pending);
  const [firstSend, setFirstSend] = useState<{ world: string; session: string; revision: number }>();
  useEffect(() => { setFirstSend(undefined); }, [worldId]);
  const confirmation = firstSend?.world === worldId && firstSend.session === sessionId ? firstSend : undefined;
  function confirm(mode: CreationDraft["mode"]) {
    if (!confirmation) return;
    setFirstSend(undefined);
    send(confirmation.session, confirmation.revision, mode);
  }
  const composer = useRef<HTMLTextAreaElement>(null);
  return <AssistantFrame floating={floating} toggleFloating={toggleFloating} close={close}>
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
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="引用文件" disabled={locked || !files.length}><Paperclip /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" sideOffset={8}>
                {files.map(file => <DropdownMenuItem key={file.id} onSelect={() => quoteFile({
                  worldId: file.worldId, resourceId: file.id, version: file.version, path: file.path, text: "",
                })}><FileText />{file.path}</DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
            {worldSessions.length > 0 && <Select value={sessionId || "default"} disabled={locked} onValueChange={value => edit({ sessionId: value === "default" ? "" : value })}>
              <SelectTrigger aria-label="共创会话" size="sm" className="assistant-select"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="default">默认会话</SelectItem>
                {worldSessions.map(session => <SelectItem key={session.id} value={session.id}>{session.name}</SelectItem>)}
              </SelectContent>
            </Select>}
            <Select value={draft.mode} disabled={locked} onValueChange={value => edit({ mode: value as CreationDraft['mode'] })}>
              <SelectTrigger aria-label="蓝图应用方式" size="sm" className="assistant-select"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="suggest">仅建议</SelectItem><SelectItem value="apply">按授权应用</SelectItem></SelectContent>
            </Select>
            <Button
              size="icon-sm"
              className="send-message"
              disabled={draft.busy || !worldId || !draft.message.trim() || !view || !draft.pending && !model.data?.configured}
              aria-label={draft.pending ? '重试原发送' : '发送给 AI'}
              onClick={() => draft.pending || knownSessions.has(sessionId) ? send(sessionId, model.data?.revision ?? 0) :
                setFirstSend({ world: worldId, session: sessionId, revision: model.data?.revision ?? 0 })}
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
      <Dialog open={Boolean(confirmation)} onOpenChange={open => { if (!open) setFirstSend(undefined); }}>
        <DialogContent onCloseAutoFocus={event => {
          event.preventDefault();
          if (!composer.current?.disabled) composer.current?.focus();
        }}>
          <DialogHeader>
            <DialogTitle>开始世界共创</DialogTitle>
            <DialogDescription>提问与获准读取的蓝图、部分 Wiki 结构及引用会交给当前模型。选择这次如何处理建议，读取与写入仍按会话权限检查。正式创建由你确认。</DialogDescription>
          </DialogHeader>
          <Button variant="ghost" onClick={() => { setFirstSend(undefined); navigate(pathFor(worldId, 'settings')); }}>查看操作权限、主动性与创作参与度</Button>
          <DialogFooter>
            <Button variant="outline" onClick={() => confirm('suggest')}>仅生成建议</Button>
            <Button onClick={() => confirm('apply')}>按授权应用建议</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AssistantFrame>
}
