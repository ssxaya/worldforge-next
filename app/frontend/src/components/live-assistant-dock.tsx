import { AssistantFrame } from './assistant-dock.tsx';
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  ArrowUp,
  ArrowDown,
  FileText,
  Plus,
  Paperclip,
  CirclePause,
  Download,
  Play,
  FileCheck2,
  FolderPlus,
  ChevronRight,
  ChevronLeft,
  Library,
  Square,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { downloadFile } from '../download.ts';
import { api } from '../api.ts';
import { errorText, useWorkspaceRead } from '../workspace-data.ts';
import { fileLimit, chatWorld, currentConversation, type ComposeTurn, type CreationDraft, type Quote } from '../hooks/use-creation-chat.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { CollaborationStatus, statuses } from './live-collaboration.tsx';
import { pathFor } from '../world.ts';
import type { Resource } from '../../../contracts/workspace.ts';
import { CallLimit } from "./call-limit"
import { useComposerAnchor } from "../hooks/use-composer-anchor"
import { ModelQuickSettings } from "./model-quick-settings"
import { QuestionCard } from "./question-card"
import { TaskPermission } from "./task-permission"
import type { DirectoryEntry } from '../../../contracts/workspace-read.ts';
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover"
import { useSpacePage } from "./material-picker"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select"
export type { Quote };

const ChatTranscript = lazy(() => import('./chat-transcript.tsx'));

function ConversationLog({ worldId, sessionId, taskId }: { worldId: string; sessionId: string; taskId: string }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function download() {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      const log = await api.exportAgentLog('full', { worldId, sessionId, taskId });
      const scope = log.conversation;
      const ids = new Set(log.tasks.map(task => task.id));
      if (scope?.worldId !== worldId || scope.sessionId !== sessionId || scope.taskId !== taskId ||
          !ids.has(taskId) || log.tasks.some(task => task.sessionId !== sessionId) ||
          log.runs.some(run => !run.taskId || !ids.has(run.taskId))) throw new Error('对话范围不匹配');
      downloadFile(new Blob([JSON.stringify(log, null, 2)], { type: 'application/json' }),
        'worldforge-chat-' + taskId + '.json');
      setNotice(!log.runs.some(run => run.taskId === taskId) ? '已导出任务记录，本次运行详情未保留。' :
        log.runs.some(run => run.truncated) || log.droppedRuns ? '已导出可用记录，部分详情可能已清理。' : '已导出本对话日志。');
    } catch { setNotice('下载失败，请重试。'); }
    finally { setBusy(false); }
  }
  return <div className="conversation-log">
    <Button size="xs" variant="ghost" title="含本对话的提示、原文和回复，分享前请检查" disabled={busy} onClick={() => void download()}>
      <Download aria-hidden />{busy ? '正在导出' : '下载对话日志'}
    </Button>
    {notice && <small role="status">{notice}</small>}
  </div>;
}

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

type AttachFiles = (limit: number, files?: File[]) => void;

function QuotePicker({ pickingFiles,review,files, quotes, limit, locked, add, remove, openSpace, worldName, attachFiles }: {
  pickingFiles:(active:boolean)=>void;review?:()=>void;worldName: string; attachFiles: AttachFiles;
  files: Resource[]; quotes: Quote[]; limit: number; locked: boolean;
  add(quote: Quote): void; remove(quote: Quote): void; openSpace(): void;
}) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<'add' | 'local' | 'space'>('add');
  useLayoutEffect(()=>{
    if(!open || section!=='space') return;
    pickingFiles(true);
    return ()=>pickingFiles(false);
  },[open,section,pickingFiles]);
  const { trigger, measure, placement } = useComposerAnchor(true);
  const picker = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const { page, search, pagination, visible } = useSpacePage(files, 12);
  const selected = new Map(quotes.map(q => [q.resourceId, q]));
  const full = quotes.length >= limit;
  function attach(input: HTMLInputElement) {
    const chosen = Array.from(input.files ?? []);
    input.value = '';
    if (!chosen.length || locked || full) return;
    setOpen(false);
    attachFiles(limit, chosen);
  }
  useLayoutEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('input[type=search],button:not(:disabled):not(.chat-back)')?.focus();
  }, [open, section]);
  return <Popover open={open} onOpenChange={value => {
    if (value) { measure(); setSection('add'); }
    setOpen(value);
  }}>
    <input hidden type="file" multiple ref={picker} aria-label="从电脑选择并引用" accept=".txt,.md,.markdown,.pdf,.docx"
      disabled={locked || full} onChange={event => attach(event.currentTarget)} />
    <input hidden type="file" multiple aria-label="选择文件夹并引用" ref={node => { folder.current = node; if (node) node.webkitdirectory = true; }}
      disabled={locked || full} onChange={event => attach(event.currentTarget)} />
    <PopoverTrigger asChild><Button className="assistant-attach" ref={trigger} variant="ghost" size="icon-sm" aria-label="引用文件"
      disabled={locked} title="添加文件、文件夹或空间资料"><Plus /></Button></PopoverTrigger>
    <PopoverContent ref={menu} aria-label={section === 'space' ? '从空间引用' : '添加'} {...placement}
      className={section === 'space' ? 'material-picker chat-picker' : 'chat-add'} align="start" collisionPadding={10}>
      {section === 'add' ? <>
        <small>添加</small>
        {review && <Button variant="ghost" onClick={()=>{setOpen(false);review();}}>逐份核对资料</Button>}
        <Button variant="ghost" onClick={() => setSection('local')}><Paperclip />文件和文件夹<ChevronRight /></Button>
        <Button variant="ghost" onClick={() => setSection('space')}><Library />空间<ChevronRight /></Button>
      </> : <>
        <Button className="chat-back" size="xs" variant="ghost" onClick={() => setSection('add')}><ChevronLeft />添加</Button>
        {section === 'local' ? <>
          <Button variant="ghost" disabled={locked || full} onClick={() => picker.current?.click()}><FileText />从电脑添加文件</Button>
          <Button variant="ghost" disabled={locked || full} onClick={() => folder.current?.click()}><FolderPlus />添加文件夹</Button>
          <small>保存到「{worldName}」的空间 · 资料/导入/</small>
          {full && <p role="status">已达到上限，请先移除部分引用。</p>}
        </> : <>
      <strong>{limit === 12 ? '普通问答' : limit===100?'逐份核对':'阶段构思'} · 已引用 {quotes.length} / {limit} 份资料</strong>
      {files.length ? <>
        {search}
        {!visible.length && <p>没有匹配的资料</p>}
        <ul key={page}>{visible.map(file => {
          const existing = selected.get(file.id);
          // Never replace a version or selection with the entire current file.
          const other = existing && (existing.start !== undefined || existing.version !== file.version);
          return <li key={file.id}><label>
            <input type="checkbox" checked={!!existing && !other} disabled={locked || other || (!existing && full)}
              onChange={() => existing ? remove(existing) : add({
                worldId: file.worldId, resourceId: file.id, version: file.version, path: file.path, text: '',
              })} />
            <span>{file.path} · v{file.version}{other && '（已有选段或其他版本）'}</span>
          </label></li>;
        })}</ul>
        {pagination}
      </> : <p>当前空间没有可引用的资料</p>}
      {full && <p role="status">已达到上限，请先移除部分引用。</p>}
      {!files.length && <Button variant="outline" size="sm" onClick={openSpace}>前往空间查看资料</Button>}
        </>}
      </>}
    </PopoverContent>
  </Popover>;
}

export function LiveAssistantDock({
  floating,
  toggleFloating,
  close,
  worldId,
  worldName,
  attachFiles,
  worldAgent,
  draft,
  edit,
  send,
  revision,
  navigate,
  removeQuote,
  openFile,
  files,
  pickingFiles,
  entries,
  quoteFile,
}: {
  floating: boolean
  toggleFloating: () => void
  close: () => void
  worldId: string
  worldName: string
  attachFiles: AttachFiles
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
  pickingFiles:(active:boolean)=>void
  quoteFile: (quote: Quote) => void
}) {
  const { view, act } = useLiveCollaboration();
  const model = useWorkspaceRead('model-settings', api.modelSettings, true, revision);
  const sessions = view?.sessions ?? [];
  const knownSessions = new Set(view?.tasks.filter(task => chatWorld(task) === worldId).map(task => task.sessionId));
  const occupied = new Set(view?.tasks.map(task => task.sessionId));
  const worldSessions = sessions.filter(session => knownSessions.has(session.id) || !occupied.has(session.id));
  const sessionId = currentConversation(worldId, draft, view);
  const tasks = useMemo(() => view?.tasks.filter(task => chatWorld(task) === worldId && task.sessionId === sessionId) ?? [],
    [view?.tasks, worldId, sessionId]);
  // An automatic write inherits its parent’s queue position, including after a restart.
  const pending = new Map(tasks.filter(task => !["completed", "cancelled", "conflict", "failed"].includes(task.status)).map(task => [task.id, task]))
  const active = tasks.map(task => pending.get(task.id) ?? (task.worldAgent?.executor === 'agents-sdk-v1'
    ? pending.get(task.worldAgent.delegation?.executionId ?? '') : undefined)).find(Boolean)
  const latest = active ?? tasks.at(-1)
  const running = active?.status === "queued" || active?.status === "running"
  const replyTask = tasks.findLast(task => !task.adoption && !task.rework && task.conversation?.reply)
  const reply = replyTask?.conversation?.reply
  const previousTurn = tasks.findLast(task => !task.adoption && !task.rework && task.conversation)?.conversation;
  const questions = reply?.questions ?? (!replyTask?.conversation?.phase
    ? reply?.structure?.openQuestions?.map(title => ({ title, options: [] })) ?? [] : [])
  const pendingChoices = latest && latest.needed.length > 0 && ["waiting", "blocked", "interrupted"].includes(latest.status)
  const canResume = latest && (["interrupted", "paused"].includes(latest.status) || latest.status === "failed" && latest.retryable !== false)
  const searching = draft.search !== undefined;
  const revising = !searching && draft.revisionDraft !== undefined;
  const message = searching ? draft.search! : revising ? draft.revisionDraft! : draft.message;
  const changeMessage = (value: string) => edit(searching ? { search: value } : revising ? { revisionDraft: value } : { message: value });
  const quotes = draft.quotes;
  const reviewing=worldAgent&&!searching&&!revising&&draft.reviewLimit!==undefined;
  const limit = reviewing?100:fileLimit(worldAgent ? undefined : previousTurn?.phase);
  const attachable = useMemo(() => files.filter(file => file.worldId === worldId && /\.(txt|md|markdown|docx|pdf)$/i.test(file.path)), [files, worldId]);
  const priorReview=tasks.findLast(t=>t.status==='completed'&&t.sessionId===sessionId&&
    t.worldAgent?.executor==='agents-sdk-v1'&&t.worldAgent.review)?.worldAgent;
  const prior=priorReview?.executor==='agents-sdk-v1'&&priorReview.request.worldId===worldId?priorReview:undefined;
  const changed=prior?.request.sources.flatMap((s,index)=>{
    if(prior.review?.excluded.includes(index)||s.range)return [];
    const file=attachable.find(f=>f.id===s.resourceId&&f.version!==s.version);
    return file?[{worldId,resourceId:file.id,version:file.version,path:file.path,text:''}]:[];
  })??[];
  const referenceCount = quotes.length + (worldAgent ? draft.objectQuotes.length : 0);
  const [visibleQuotes, setVisibleQuotes] = useState(20);
  useEffect(() => { setVisibleQuotes(20); }, [worldId, sessionId]);
  const inputLocked = draft.busy || Boolean(draft.pending);
  const locked = inputLocked || Boolean(draft.upload);
  const [resumeLimit, setResumeLimit] = useState<{id:string;value:number}>();
  const reviewWork=latest?.worldAgent?.executor==='agents-sdk-v1'&&latest.worldAgent.review?latest.worldAgent:undefined;
  const budget = latest && resumeLimit?.id === latest.id ? resumeLimit.value : reviewWork?.review?.limit??latest?.conversation?.materials?.budget;
  const invalidBudget = budget !== undefined && (budget < 3 || budget > 10000 || !Number.isInteger(budget));
  const [controlBusy, setControlBusy] = useState(false)
  const [controlError, setControlError] = useState("")
  async function control(type: "task.pause" | "task.resume" | "task.cancel", reviewOnly = false) {
    if (!latest || controlBusy) return
    setControlBusy(true); setControlError("")
    try { await act({ type, id: latest.id, expectedVersion: latest.version,
      ...(type === 'task.resume' && !reviewOnly && latest.effort?.rejected ? { useDefaultEffort: true } : {}), budget:type === 'task.resume' && !reviewOnly ? budget : undefined, reviewOnly:reviewOnly ? true : undefined }) }
    catch (cause) { setControlError(errorText(cause)) }
    finally { setControlBusy(false) }
  }
  useEffect(() => { setControlError(''); }, [worldId, sessionId, latest?.id]);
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
  const sendButton = useRef<HTMLButtonElement>(null);
  const composing = useRef(false);
  function handleMessageKey(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.altKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    if (event.repeat || locked) return;
    if (event.ctrlKey) {
      const input = event.currentTarget;
      if (input.value.length - (input.selectionEnd - input.selectionStart) >= input.maxLength) return;
      input.setRangeText('\n', input.selectionStart, input.selectionEnd, 'end');
      changeMessage(input.value);
      return;
    }
    // Only the existing send action can submit. The running task's pause button is separate.
    sendButton.current?.click();
  }
  function followUp(text: string) {
    if (locked || !composer.current) return;
    const prefix = message ? message + '\n\n' : '';
    const excerpt = Array.from(text.slice(0, 480)).slice(0, 240).join('');
    const next = prefix + '关于「' + excerpt + (excerpt.length < text.length ? '…' : '') + '」，我想追问：';
    if (next.length > composer.current.maxLength) {
      edit({ error: '输入框剩余空间不足，请先缩短草稿再追问。' });
    } else {
      changeMessage(next);
    }
    composer.current.focus();
  }
  function openRoute(route: string) {
    navigate(route);
    if (!floating && matchMedia('(max-width: 840px)').matches) close();
  }
  const sessionControl = worldSessions.length > 0 && <Select value={sessionId || "default"} disabled={locked}
    onValueChange={value => edit({ sessionId: value === "default" ? "" : value })}>
    <SelectTrigger aria-label="共创会话" size="sm" className="assistant-select"><SelectValue /></SelectTrigger>
    <SelectContent>
      <SelectItem value="default">默认会话</SelectItem>
      {worldSessions.map(session => <SelectItem key={session.id} value={session.id}>{session.name}</SelectItem>)}
    </SelectContent>
  </Select>;
  return <AssistantFrame floating={floating} toggleFloating={toggleFloating} close={close} sessionControl={sessionControl}>
      <ConversationScroll key={worldId + ':' + sessionId}>
          <CollaborationStatus />
          {!worldId && <p>打开已保存的世界或草案后，可以开始共创。</p>}
          {worldId && <>
            {tasks.length > 0 && <Suspense fallback={<p role="status">正在打开对话…</p>}><ChatTranscript key={worldId + ':' + sessionId}
              followUp={locked ? undefined : followUp} tasks={tasks} currentTask={latest?.id} worldId={worldId} files={files} entries={entries} navigate={openRoute}
              modelRevision={model.data?.configured ? model.data.revision : undefined} /></Suspense>}
            {draft.busy && <p role="status">{worldAgent ? '正在发送…' : '正在启动构思…'}</p>}
            {latest && !pendingChoices && latest.status !== "completed" && <div className="assistant-task-state" data-recovery={canResume || undefined} data-task-id={latest.id}>
              {running ? <p className="assistant-task-progress" role="status">
                <span className="assistant-task-dots" role="img" aria-label="正在分析">{Array.from('正在分析...').map((letter, i) =>
                  <span aria-hidden="true" key={i}>{letter}</span>)}</span>
                {latest.conversation && latest.partialReply && <>
                  <span aria-hidden="true">·</span>
                  <span className="assistant-task-preview" aria-hidden="true"><span>{latest.partialReply}</span></span>
                </>}
              </p> : canResume || latest.error || latest.status === "failed" ? <>
                <div className="recovery-heading">
                  <strong role="status"><CirclePause aria-hidden />{statuses[latest.status]}</strong>
                  {(latest.error || latest.status === "failed" || latest.status === "interrupted") &&
                    <ConversationLog key={latest.id} worldId={worldId} sessionId={latest.sessionId} taskId={latest.id} />}
                  {latest.status === "paused" && <Button size="xs" variant="ghost" disabled={controlBusy}
                    onClick={() => void control("task.cancel")}>结束本轮</Button>}
                </div>
                {latest.step && latest.step !== statuses[latest.status] && latest.step !== '用户已暂停，已保存成果保留' &&
                  <p className="recovery-detail">{latest.step}</p>}
              </> : <p role="status">{statuses[latest.status]} · {latest.step}</p>}
              {latest.error && latest.error !== latest.step && <p role="alert">{latest.error}</p>}
              {reviewWork?.review && <details open={!running}>
                <summary>已处理 {reviewWork.review.done.length} / {reviewWork.request.sources.length} 份 · 已用 {reviewWork.review.used} / {reviewWork.review.limit} 次</summary>
                <p>累计上限跨暂停与重试保留。缩小范围后重新核对读取授权。</p>
                {!running && <ul className="quote-list">{reviewWork.request.sources.map((s,i)=>
                  <li key={s.resourceId}>第 {i+1} 份 · {files.find(f=>f.id===s.resourceId)?.path??'原资料'} v{s.version}
                    {reviewWork.review!.excluded.includes(i)?'已排除':<>
                      {reviewWork.review!.waiting.includes(i)?'等待授权':reviewWork.review!.done.includes(i)?'已处理':'未完成'}
                      <Button size="xs" variant="ghost" onClick={()=>void act({type:'task.exclude-source',id:latest.id,
                        expectedVersion:latest.version,resourceId:s.resourceId}).catch(e=>setControlError(errorText(e)))}>排除第 {i+1} 份</Button>
                    </>}
                  </li>)}</ul>}
              </details>}
              {latest.status==='cancelled' && latest.hasSavedProposal && <Button size="sm" variant="outline" disabled={controlBusy}
                onClick={()=>void control("task.resume",true)}>仅审阅取消前的候选</Button>}
              {canResume && <>
                {reviewWork && <label>任务累计调用上限<input type="number" min={3} max={10000} value={budget||''}
                  onChange={e=>setResumeLimit({id:latest.id,value:Number(e.target.value)})} /></label>}
                {!reviewWork && budget !== undefined && <CallLimit key={latest.id} resume disabled={controlBusy} value={budget}
                  change={value => setResumeLimit({ id: latest.id, value })} />}
                {invalidBudget && <small role="alert">请输入 3 到 10000 之间的整数</small>}
                <Button size="sm" disabled={controlBusy || invalidBudget} onClick={() => void control("task.resume")}>
                  <Play />{latest.effort?.rejected ? '按服务默认重试此步' : '继续原任务'}
                </Button>
                {latest.hasSavedProposal && <>
                  <Button size="sm" variant="outline" disabled={controlBusy} onClick={() => void control("task.resume",true)}>
                    <FileCheck2 />结束生成并审阅已有候选
                  </Button>
                  <small>仅在本机审阅，不调用模型或自动写入。</small>
                </>}
              </>}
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
          {draft.upload && <div className="chat-upload">
            {draft.upload.failure ? <>
              <p role="alert">{draft.upload.failure}</p>
              <div>
                {draft.upload.retryable && <Button type="button" size="xs" variant="outline" onClick={() => attachFiles(limit)}>
                  {draft.upload.prepared ? '核对并重试原保存' : '重试上传'}
                </Button>}
                <Button type="button" size="xs" variant="ghost" onClick={() => edit({ upload: undefined })}>放弃本次引用</Button>
              </div>
            </> : <p role="status">{draft.upload.progress}</p>}
          </div>}
          {!searching && !revising && referenceCount > 0 && <details className="draft-references" key={worldId} open={referenceCount <= 2}>
          <summary>本轮引用 {referenceCount} · 资料 {quotes.length} / {limit}{worldAgent && ' · 条目 ' + draft.objectQuotes.length + ' / 12'}</summary>
          {worldAgent && draft.objectQuotes.length > 0 && <ul aria-label="已引用的条目" className="quote-list">
            {draft.objectQuotes.map(entry => <li key={entry.id}>
              <span className="min-w-0 grow">{entry.title}</span>
              <Button variant="ghost" size="icon-xs" aria-label={`移除 ${entry.title} 的引用`} disabled={locked}
                onClick={() => edit({ objectQuotes: draft.objectQuotes.filter(item => item.id !== entry.id) })}><X /></Button>
            </li>)}
          </ul>}
          {quotes.length > 0 && (
            <ul aria-label="已引用的资料" className="quote-list">
              {quotes.slice(0, visibleQuotes).map((quote) => (
                <li key={[quote.worldId, quote.resourceId, quote.version, quote.start, quote.end].join(":")}>
                  <FileText className="mt-0.5 size-3.5 shrink-0" />
                  <div className="min-w-0 grow">
                    <button type="button" className="source-link" onClick={() => openFile(quote)}>{quote.path} · v{quote.version}{quote.start !== undefined && quote.end !== undefined && ' · 选段 ' + (quote.start + 1) + '–' + quote.end}</button>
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
          {quotes.length > visibleQuotes && <Button size="xs" variant="ghost" onClick={() => setVisibleQuotes(visibleQuotes + 50)}>再显示 50 份</Button>}
          </details>}
          {revising && <div className="flex items-center justify-between gap-2 text-xs">
            <span>{draft.revisionKind === 'entry' ? '条目' : '正文'}返工 · 不附带草稿引用，原草稿已保留</span>
            <Button variant="ghost" size="xs" disabled={inputLocked} onClick={() => {
              if (window.confirm('放弃本轮返工意见？')) edit({revisionDraft:undefined, revisionKind:undefined});
            }}>退出返工</Button>
          </div>}
          {searching && <div className="flex items-center justify-between gap-2 text-xs">
            <span>AI 搜索 · 仅查阅{referenceCount ? ' · 不附带草稿引用' : draft.message && ' · 原草稿已保留'}</span>
            <Button type="button" size="xs" variant="ghost" disabled={inputLocked} onClick={() => {
              edit({ search: undefined }); composer.current?.focus();
            }}>退出搜索</Button>
          </div>}
          {reviewing && <div className="flex flex-wrap items-center gap-2 text-xs">
            <strong>逐份核对 · 只读</strong>
            <label>累计调用上限<input type="number" className="w-16" min={3} max={10000} value={draft.reviewLimit||''}
              disabled={locked} onChange={e=>edit({reviewLimit:Number(e.target.value)})}/></label>
            {!quotes.length&&prior&&changed.length>0&&<Button size="xs" variant="outline" disabled={locked}
              onClick={()=>edit({quotes:changed,message:draft.message||prior.request.prompt})}>仅引用上次核对后更新的 {changed.length} 份</Button>}
            {!quotes.length&&attachable.length>0&&attachable.length<=100&&<Button size="xs" variant="outline" disabled={locked}
              onClick={()=>edit({quotes:attachable.map(f=>({worldId,resourceId:f.id,version:f.version,path:f.path,text:''}))})}>
              引用全部 {attachable.length} 份</Button>}
            <Button size="xs" variant="ghost" disabled={locked} onClick={()=>edit({reviewLimit:undefined})}>退出核对</Button>
            <p>仅发送所选资料。每段最多 6000 字，按段调用，可能产生费用。</p>
          </div>}
          <Textarea
            ref={composer}
            aria-label="向 AI 提问"
            placeholder="向 AI 提问，Enter 发送，Ctrl+Enter 换行"
            aria-keyshortcuts="Enter Control+Enter"
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onBlur={() => { composing.current = false; }}
            onKeyDown={handleMessageKey}
            value={message}
            disabled={inputLocked}
            maxLength={4000}
            onChange={(event) => changeMessage(event.target.value)}
            className="message-box"
          />
          <div className="composer-actions">
            {worldId && !searching && !revising && <QuotePicker pickingFiles={pickingFiles} review={worldAgent&&!reviewing?()=>edit({reviewLimit:20}):undefined} key={worldId + ':' + sessionId} files={attachable} quotes={quotes} limit={limit} locked={locked}
              worldName={worldName} attachFiles={attachFiles} add={quoteFile} remove={removeQuote} openSpace={() => openRoute(pathFor(worldId, "space", "files"))} />}
            {worldAgent && !searching && !revising && !reviewing && <Button size="sm" variant="ghost" type="button" disabled={locked || !draft.message.trim() || !model.data?.configured || !view || Boolean(active)}
              onClick={() => { if (model.data?.configured) send(sessionId, model.data.revision, 'suggest', { message: draft.message, quotes, workbench: true, fromComposer: true }); }}>拟修改建议</Button>}
            <ModelQuickSettings key={worldId} current={model.data} sessionId={sessionId} worldId={worldId}
              changed={model.retry} locked={locked || Boolean(active)}
              openSettings={() => openRoute(pathFor(worldId, 'settings', 'model'))} />
            {running ? <Button className="send-message" size="icon-sm" aria-label="停止执行" title="暂停本轮，可继续原任务"
              disabled={controlBusy} onClick={() => void control("task.pause")}><Square /></Button> : <Button
              ref={sendButton}
              title={draft.pending ? '重试原发送' : 'Enter 发送，Ctrl+Enter 换行'}
              size="icon-sm"
              className="send-message"
              disabled={draft.busy || Boolean(draft.upload) || (searching || revising) && !worldAgent || !worldId || !draft.pending && (!message.trim() || !model.data?.configured) || !view || Boolean(active)}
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
