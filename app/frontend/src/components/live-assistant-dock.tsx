import { AssistantFrame } from './assistant-dock.tsx';
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import {
  ArrowUp,
  ArrowDown,
  FileText,
  Paperclip,
  Square,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { api } from '../api.ts';
import { errorText, useWorkspaceRead } from '../workspace-data.ts';
import { chatWorld, currentConversation, type ComposeTurn, type CreationDraft, type Quote } from '../hooks/use-creation-chat.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { CollaborationStatus, statuses } from './live-collaboration.tsx';
import { pathFor } from '../world.ts';
import type { Resource } from '../../../contracts/workspace.ts';
import { ModelQuickSettings } from "./model-quick-settings"
import { QuestionCard } from "./question-card"
import { TaskPermission } from "./task-permission"
import type { DirectoryEntry } from '../../../contracts/workspace-read.ts';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select"
export type { Quote };

const ChatTranscript = lazy(() => import('./chat-transcript.tsx'));

// Radix owns the only vertical viewport, including the live status below the thread.
function ConversationScroll({ children }: { children: React.ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLElement | null>(null);
  const [reading, setReading] = useState(false);
  useLayoutEffect(() => {
    const content = body.current!;
    const scroll = content.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    viewport.current = scroll;
    let following = true;
    function onScroll() {
      following = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 12;
      setReading(!following);
    }
    const observer = new ResizeObserver(() => {
      if (following) scroll.scrollTop = scroll.scrollHeight;
      else if (scroll.scrollHeight <= scroll.clientHeight + 12) onScroll();
    });
    observer.observe(content);
    observer.observe(scroll);
    scroll.addEventListener('scroll', onScroll);
    return () => {
      observer.disconnect();
      scroll.removeEventListener('scroll', onScroll);
    };
  }, []);
  return <div className="conversation-panel">
    <ScrollArea className="assistant-scroll">
      <div ref={body} className="conversation">{children}</div>
    </ScrollArea>
    {reading && <Button type="button" variant="secondary" size="sm" className="chat-latest" onClick={() => {
      const scroll = viewport.current!;
      scroll.scrollTop = scroll.scrollHeight;
      scroll.focus({ preventScroll: true });
    }}><ArrowDown />回到最新消息</Button>}
  </div>;
}

export function LiveAssistantDock({
  floating,
  toggleFloating,
  close,
  worldId,
  worldAgent,
  draft,
  edit,
  send,
  revision,
  navigate,
  removeQuote,
  openFile,
  files,
  entries,
  quoteFile,
}: {
  floating: boolean
  toggleFloating: () => void
  close: () => void
  worldId: string
  worldAgent: boolean
  draft: CreationDraft
  edit: (change: Partial<CreationDraft>) => void
  send: (sessionId: string, modelRevision: number, mode?: CreationDraft['mode'], turn?: ComposeTurn) => void
  revision: number
  navigate: (route: string) => void
  removeQuote: (quote: Quote) => void
  openFile: (quote: Quote) => void
  entries: DirectoryEntry[]
  files: Resource[]
  quoteFile: (quote: Quote) => void
}) {
  const { view, act } = useLiveCollaboration();
  const model = useWorkspaceRead('model-settings', api.modelSettings, true, revision);
  const sessions = view?.sessions ?? [];
  const knownSessions = new Set(view?.tasks.filter(task => chatWorld(task) === worldId).map(task => task.sessionId));
  const occupied = new Set(view?.tasks.map(task => task.sessionId));
  const worldSessions = sessions.filter(session => knownSessions.has(session.id) || !occupied.has(session.id));
  const sessionId = currentConversation(worldId, draft, view);
  const tasks = view?.tasks.filter(task => chatWorld(task) === worldId && task.sessionId === sessionId) ?? [];
  const active = tasks.find(task => !["completed", "cancelled", "conflict", "failed"].includes(task.status))
  const latest = active ?? tasks.at(-1)
  const running = active?.status === "queued" || active?.status === "running"
  const replyTask = tasks.findLast(task => !task.adoption && task.conversation?.reply)
  const reply = replyTask?.conversation?.reply
  const previousTurn = tasks.findLast(task => !task.adoption && task.conversation)?.conversation;
  const questions = reply?.questions ?? (!replyTask?.conversation?.phase
    ? reply?.structure?.openQuestions?.map(title => ({ title, options: [] })) ?? [] : [])
  const pendingChoices = latest && latest.needed.length > 0 && ["waiting", "blocked", "interrupted"].includes(latest.status)
  const canResume = latest && (["interrupted", "paused"].includes(latest.status) || latest.status === "failed" && latest.retryable !== false)
  const quotes = draft.quotes;
  const attachable = files.filter(file => /\.(txt|md|markdown|docx|pdf)$/i.test(file.path));
  const locked = draft.busy || Boolean(draft.pending);
  const [resumeLimit, setResumeLimit] = useState<{id:string;value:number}>();
  const budget = latest && resumeLimit?.id === latest.id ? resumeLimit.value : latest?.conversation?.materials?.budget;
  const [controlBusy, setControlBusy] = useState(false)
  const [controlError, setControlError] = useState("")
  async function control(type: "task.pause" | "task.resume" | "task.cancel") {
    if (!latest || controlBusy) return
    setControlBusy(true); setControlError("")
    try { await act({ type, id: latest.id, expectedVersion: latest.version, budget:type === 'task.resume' ? budget : undefined }) }
    catch (cause) { setControlError(errorText(cause)) }
    finally { setControlBusy(false) }
  }
  const [firstSend, setFirstSend] = useState<{ world: string; session: string; revision: number }>();
  useEffect(() => { setFirstSend(undefined); }, [worldId]);
  const confirmation = firstSend?.world === worldId && firstSend.session === sessionId ? firstSend : undefined;
  function confirm(mode: CreationDraft["mode"]) {
    if (!confirmation) return;
    setFirstSend(undefined);
    send(confirmation.session, confirmation.revision, mode);
  }
  function submitMessage() {
    const modelRevision = model.data?.revision ?? 0;
    if (draft.pending) { send(sessionId, modelRevision); return; }
    if (worldAgent) { send(sessionId, modelRevision); return; }
    if (!knownSessions.has(sessionId)) { setFirstSend({ world: worldId, session: sessionId, revision: modelRevision }); return; }
    send(sessionId, modelRevision, previousTurn?.mode, previousTurn?.phase ? {
      message: draft.message, quotes, phase: 'refine', fromComposer: true,
    } : undefined);
  }
  const composer = useRef<HTMLTextAreaElement>(null);
  function followUp(text: string) {
    if (locked || !composer.current) return;
    const prefix = draft.message ? draft.message + '\n\n' : '';
    const excerpt = Array.from(text.slice(0, 480)).slice(0, 240).join('');
    const next = prefix + '关于「' + excerpt + (excerpt.length < text.length ? '…' : '') + '」，我想追问：';
    if (next.length > composer.current.maxLength) {
      edit({ error: '输入框剩余空间不足，请先缩短草稿再追问。' });
    } else {
      edit({ message: next, error: '' });
    }
    composer.current.focus();
  }
  function openRoute(route: string) {
    navigate(route);
    if (!floating && matchMedia('(max-width: 840px)').matches) close();
  }
  return <AssistantFrame floating={floating} toggleFloating={toggleFloating} close={close}>
      <ConversationScroll key={worldId + ':' + sessionId}>
          <CollaborationStatus />
          {!worldId && <p>打开已保存的世界或草案后，可以开始共创。</p>}
          {worldId && <>
            {tasks.length > 0 && <Suspense fallback={<p role="status">正在打开对话…</p>}><ChatTranscript key={worldId + ':' + sessionId}
              followUp={locked ? undefined : followUp} tasks={tasks} currentTask={latest?.id} worldId={worldId} files={files} entries={entries} navigate={openRoute}
              modelRevision={model.data?.configured ? model.data.revision : undefined} /></Suspense>}
            {draft.busy && <p role="status">{worldAgent ? '正在发送…' : '正在启动构思…'}</p>}
            {latest && !pendingChoices && latest.status !== "completed" && <div className="assistant-task-state" data-task-id={latest.id}>
              {running ? <p className="assistant-task-progress" role="status">
                <span>正在分析<span className="assistant-task-dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span></span>
                <span aria-hidden="true">·</span>
                {latest.conversation && latest.partialReply &&
                  <span className="assistant-task-preview" aria-hidden="true"><span>{latest.partialReply}</span></span>}
                <span className="assistant-task-step">{latest.step}</span>
              </p> : <p role="status">{statuses[latest.status]} · {latest.step}</p>}
              {latest.error && latest.error !== latest.step && <p role="alert">{latest.error}</p>}
              {canResume && budget !== undefined && <label>本次继续最多调用 <input aria-label="继续调用上限" className="w-20" type="number" min={3} max={10000} value={budget || ''}
                onChange={e => setResumeLimit({id:latest.id,value:Number(e.target.value)})} /> 次</label>}
              {canResume && <Button size="sm" variant="outline" disabled={controlBusy || budget !== undefined && (budget < 3 || budget > 10000 || !Number.isInteger(budget))} onClick={() => void control("task.resume")}>继续原任务</Button>}
              {latest.status === "paused" && <Button size="sm" variant="ghost" disabled={controlBusy} onClick={() => void control("task.cancel")}>结束本轮</Button>}
            </div>}
          </>}
      </ConversationScroll>
      <footer className="assistant-footer">
        {pendingChoices ? <TaskPermission key={latest.id} task={latest} inChat /> :
          !worldAgent && replyTask && questions.length > 0 && <QuestionCard key={replyTask.id} questions={questions}
            saved={draft.answers[replyTask.id]} disabled={locked || Boolean(active) || !model.data?.configured}
            change={answer => edit({ answers: { ...draft.answers, [replyTask.id]: answer } })}
            send={message => {
              const saved = draft.answers[replyTask.id];
              if (!saved || !model.data?.configured) return;
              const previousQuotes = replyTask.conversation!.quotes.filter(item => !draft.quotes.some(quote => quote.resourceId === item.resourceId)).map(item => ({
                ...item, path: files.find(file => file.id === item.resourceId)?.path ?? "引用资料", text: "",
              }));
              send(sessionId, model.data.revision, replyTask.conversation!.mode, { message, quotes: [...draft.quotes, ...previousQuotes],
                materials: replyTask.conversation!.materials ? {mode:'quick',budget:replyTask.conversation!.materials.budget} : undefined,
                phase: replyTask.conversation!.phase ? 'refine' : undefined,
                question: { id: replyTask.id, answers: saved } });
            }} />}
        <div className="composer">
          {worldAgent && draft.objectQuotes.length > 0 && <ul aria-label="已引用的条目" className="quote-list">
            {draft.objectQuotes.map(entry => <li key={entry.id}>
              <span className="min-w-0 grow">{entry.title}</span>
              <Button variant="ghost" size="icon-xs" aria-label={`移除 ${entry.title} 的引用`} disabled={locked}
                onClick={() => edit({ objectQuotes: draft.objectQuotes.filter(item => item.id !== entry.id) })}><X /></Button>
            </li>)}
          </ul>}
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
              <DropdownMenuTrigger asChild><Button className="assistant-attach" variant="ghost" size="icon-sm" aria-label="引用文件" disabled={locked} title={locked ? "正在发送，暂时无法添加引用" : "添加本轮材料"}><Paperclip /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="top" sideOffset={8}>
                {!worldId && <DropdownMenuItem disabled>请先打开一个世界</DropdownMenuItem>}
                {worldId && !attachable.length && <DropdownMenuItem onSelect={() => navigate(pathFor(worldId, "space", "files"))}>前往空间添加可引用资料</DropdownMenuItem>}
                {attachable.map(file => <DropdownMenuItem key={file.id} onSelect={() => quoteFile({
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
            <ModelQuickSettings key={worldId} current={model.data} sessionId={sessionId} worldId={worldId}
              changed={model.retry} locked={locked || Boolean(active)}
              openSettings={() => navigate(pathFor(worldId, 'settings', 'model'))} />
            {worldAgent && <Button size="sm" variant="ghost" type="button" disabled={locked || !draft.message.trim() || !model.data?.configured || !view || Boolean(active)}
              onClick={() => { if (model.data?.configured) send(sessionId, model.data.revision, 'suggest', { message: draft.message, quotes, workbench: true, fromComposer: true }); }}>拟修改建议</Button>}
            {running ? <Button className="send-message" size="icon-sm" aria-label="停止执行" title="暂停本轮，可继续原任务"
              disabled={controlBusy} onClick={() => void control("task.pause")}><Square /></Button> : <Button
              size="icon-sm"
              className="send-message"
              disabled={draft.busy || !worldId || !draft.pending && (!draft.message.trim() || !model.data?.configured) || !view || Boolean(active)}
              aria-label={draft.pending ? '重试原发送' : '发送给 AI'}
              onClick={submitMessage}
            >
              <ArrowUp />
            </Button>}
          </div>
        </div>
        {controlError && <p role="alert">{controlError}</p>}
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
