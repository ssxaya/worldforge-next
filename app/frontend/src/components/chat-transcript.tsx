import { TaskPrompts } from './prompt-settings.tsx';
import {useLanguage} from '../language.tsx';
import { AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive, useExternalStoreRuntime, type ThreadMessageLike } from '@assistant-ui/react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { AgentTask } from '../../../contracts/collaboration.ts';
import type { QueryCoverage } from '../../../contracts/world-agent.ts';
import type { DirectoryEntry } from '../../../contracts/workspace-read.ts';
import type { Resource } from '../../../contracts/workspace.ts';
import { pathFor } from '../world.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { errorText } from '../workspace-data.ts';
import { statuses } from './live-collaboration.tsx';
import { RevisionResult } from './revision-result.tsx';
import { focusGraph } from './graph-focus.ts';
import { RecoveryButton } from './recovery.tsx';
import { WikiEditResult } from './wiki-edit-result.tsx';
import { WikiDelivery, wikiAttempt } from './wiki-delivery.tsx';
import { CheckFindings, CheckProposal, EvidenceList } from './live-world-checks.tsx';
import { CheckReceipts, TaskRecovery } from './recovery.tsx';
import { ConflictPanel } from './conflict-panel.tsx';
import { CreationProposal } from './creation-proposal.tsx';
import { ReplyActions, ReplyText } from './chat-reading.tsx';
import { Button } from './ui/button.tsx';

const convert = (message: ThreadMessageLike) => message;
const readOnly = () => Promise.resolve();
type Navigation = { worldId: string; navigate(route: string): void };
type TranscriptProps = Navigation & {
  tasks: AgentTask[];
  files: Resource[];
  entries: DirectoryEntry[];
  modelRevision?: number;
  currentTask?: string;
  followUp?: (text: string) => void;
};

// Input is already restricted to one world and session. Only adoption tasks
// inherit the original dialogue. A check remains an independent event.
function transcript(tasks: AgentTask[]) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const attempts = new Map<string, AgentTask[]>();
  const messages: ThreadMessageLike[] = [];
  const owners = new Map<string, AgentTask>();
  for (const task of tasks) {
    // The original card owns the change, execution status and recovery controls.
    const proposal = task.wikiEdit && byId.get(task.wikiEdit.proposalId)?.worldAgent;
    if (proposal?.executor === 'agents-sdk-v1' && (proposal.reply?.wiki || proposal.reply?.wikiRevision || proposal.reply?.edit)) continue;
    const parent = task.adoption && byId.get(task.adoption.proposalId);
    if (parent?.conversation && !parent.adoption) {
      const group = attempts.get(parent.id) ?? [];
      group.push(task);
      attempts.set(parent.id, group);
      continue;
    }
    const query = task.worldAgent?.executor === 'agents-sdk-v1' ? task.worldAgent : undefined;
    const conversation = task.adoption ? undefined : task.conversation;
    const prompt = query?.request.prompt ?? (conversation?.phase==='foundation' && !conversation.prompt ? '开始构思' : conversation?.prompt);
    const reply = query ? query.reply?.message ?? task.partialReply : conversation?.reply?.message;
    if (prompt) {
      messages.push({ id: task.id, role: 'user', content: prompt });
      owners.set(task.id, task);
    }
    // Keep a stable slot for the result even before the first text arrives.
    const id = task.id + '-reply';
    messages.push({ id, role: 'assistant', content: reply ?? '' });
    owners.set(id, task);
  }
  return { messages, attempts, owners };
}

function LocalLink({ href, navigate, children }: Pick<Navigation, 'navigate'> & { href: string; children: ReactNode }) {
  return <a className="source-link" href={href} onClick={event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(event.currentTarget.hash);
  }}>{children}</a>;
}

function SearchCoverage({ coverage }: { coverage?: QueryCoverage[] }) {
  if (!coverage?.length) return null;
  const groups = new Map<string, typeof coverage>();
  for (const page of coverage) {
    const group = groups.get(page.key) ?? [];
    group.push(page);
    groups.set(page.key, group);
  }
  const searches = [...groups].map(([key, pages]) => {
    const first = pages[0]!;
    const offsets = new Set(pages.map(p => p.offset));
    const missing = !offsets.has(0) || pages.some(p => p.next !== null && !offsets.has(p.next));
    const truncated = pages.some(p => p.partial);
    const count = new Set(pages.flatMap(p => p.ids)).size;
    const label = first.kind === 'wiki' ? '条目' : first.mode === 'link' ? '双链' :
      first.mode === 'mention' ? '可能的文字提及' : '原文';
    return { key, query:first.query, label, count, pages:offsets.size, missing, truncated };
  });
  return <details className="chat-references">
    <summary>查阅范围 · {searches.length} 组检索
      {searches.some(s => s.missing) ? ' · 还有未查页' : searches.some(s => s.truncated) && ' · 部分结果'}
    </summary>
    <ul>{searches.map(s => <li key={s.key}>
      {s.label}「{s.query}」 · {s.pages} 页 · {s.count} 项
      {s.missing && ' · 还有未查页'}{s.truncated && ' · 内容不完整'}
    </li>)}</ul>
    <p>仅统计获准查阅的范围，按条目或资料去重。</p>
  </details>;
}

function WikiResult({ task, worldId, navigate }: Navigation & { task: AgentTask }) {
  const { view, act } = useLiveCollaboration();
  const request = useRef<string | undefined>(undefined);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { attempt, editable } = wikiAttempt(task, view);
  const reply = task.worldAgent?.executor === 'agents-sdk-v1' && task.worldAgent.reply;
  if (!reply) return null;
  const { matches, wiki } = reply;
  const found = matches?.filter(m => !m.explicit);
  async function apply() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true); setError('');
    if (!request.current || request.current === attempt?.id) request.current = crypto.randomUUID();
    try {
      await act({ type: 'task.wiki-apply', id: request.current, proposalId: task.id });
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); submitting.current = false; }
  }
  return <>
    <SearchCoverage coverage={reply.coverage} />
    {!!reply.graphIds?.length && <Button size="sm" variant="outline" onClick={()=>{
      focusGraph(worldId,reply.graphIds!);
      navigate(pathFor(worldId,'wiki','graph'));
    }}>查看相关关系图</Button>}
    {!!reply.historyHits?.length && <details open><summary>相关变更 · {reply.historyHits.length}</summary>
      {reply.historyHits.map(hit=><RecoveryButton key={hit.operationId} worldId={worldId} origin={'修订 '+hit.revision}
        label={'预览撤回修订 '+hit.revision} scope={{kind:'operation',id:hit.operationId}} />)}
    </details>}
    {!!found?.length && <details className="chat-references" open={found.length <= 4}>
      <summary>助手查阅的条目 · {found.length}</summary>
      <ul>{found.map(item => <li key={item.id}>
        <LocalLink href={pathFor(worldId, 'wiki', item.id)} navigate={navigate}>{item.title} · v{item.version}</LocalLink>
      </li>)}</ul>
    </details>}
    {reply.edit && <WikiEditResult proposal={reply.edit} task={task} worldId={worldId} navigate={navigate} />}
    {wiki && <section className="assistant-task-state wiki-proposal" aria-label="Wiki 修改建议">
      <strong>{wiki.targetId ? '修改' : '新建'} · {wiki.title}</strong>
      <p>{{ source: '原文整理，待核对', user: '按用户要求', inference: '推断，待核实', creation: '创作候选' }[wiki.basis]} · {wiki.reason}</p>
      {wiki.sourceIds.length > 0 && <p>依据 · {reply.evidence.flatMap(e => wiki.sourceIds.includes(e.resourceId) ? [e.path + ' · v' + e.version + '（' + (e.start + 1) + '–' + e.end + '）'] : []).join('、')}</p>}
      {wiki.append && <div><strong>{wiki.targetId ? '追加正文' : '正文'}</strong><p className="whitespace-pre-wrap">{wiki.append}</p></div>}
      {wiki.fields.map(f => <p key={f.id}>{f.name} · {f.previous ?? '未填写'} → {f.value}</p>)}
      {wiki.relation && <p>建立关系 · {(wiki.relation.direction === 'in' ? [wiki.relation.otherTitle, wiki.title] : [wiki.title, wiki.relation.otherTitle]).join(' → ' + wiki.relation.name + ' → ')}</p>}
      <WikiDelivery task={task} attempt={attempt} worldId={worldId} navigate={navigate} />
      {editable && <Button type="button" size="sm" variant="outline" disabled={busy}
        onClick={() => void apply()}>{busy ? '正在提交…' : '采纳 Wiki 修改'}</Button>}
      {attempt?.receipt && attempt.wikiEdit && <LocalLink href={pathFor(worldId, 'wiki', attempt.wikiEdit.entryId)} navigate={navigate}>打开已保存的条目</LocalLink>}
      {error && <p role="alert">{error}</p>}
    </section>}
  </>;
}

function TurnSources({ task, paths, titles, worldId, navigate }: Navigation & {
  task: AgentTask; paths: Map<string, string>; titles: Map<string, string>;
}) {
  const [limit, setLimit] = useState(12);
  const query = task.worldAgent?.executor === 'agents-sdk-v1' ? task.worldAgent.request : undefined;
  const objects = query?.objects ?? task.conversation?.entryIds?.map(id => ({ id, version: undefined })) ?? [];
  const sources = query?.sources ?? task.conversation?.quotes ?? [];
  if (!objects.length && !sources.length) return null;
  return <details className="chat-references">
    <summary>本轮引用 · {[objects.length && objects.length + ' 个条目', sources.length && sources.length + ' 份资料'].filter(Boolean).join(' · ')}</summary>
    <ul>{objects.map(({ id, version }, i) => <li key={id}>
      <LocalLink href={pathFor(worldId, 'wiki', id)} navigate={navigate}>
        {titles.get(id) ?? '条目 ' + (i + 1)}{version !== undefined && ' · v' + version}
      </LocalLink>
    </li>)}
    {sources.slice(0, limit).map((source, i) => {
      const range = 'worldId' in source
        ? source.start !== undefined && source.end !== undefined ? { start: source.start, end: source.end } : undefined
        : source.range;
      return <li key={i}><LocalLink href={pathFor(worldId, 'space', source.resourceId, source.version, range)} navigate={navigate}>
        {paths.get(source.resourceId) ?? '资料 ' + (i + 1)} · v{source.version}{range && ' · 选段 ' + (range.start + 1) + '–' + range.end}
      </LocalLink></li>;
    })}</ul>
    {limit < sources.length && <Button variant="ghost" size="sm" onClick={() => setLimit(limit + 50)}>再显示 50 份</Button>}
  </details>;
}

function writeName(task: AgentTask) {
  const batch = task.adoption?.batch;
  return batch === undefined ? '整体建议' : '第 ' + (batch + 1) + ' 批';
}

function writeStatus(task: AgentTask) {
  return task.receipt ? '已写入 · 版本 ' + task.receipt.revision : task.status === 'completed' ? '已完成，未见写入回执' : statuses[task.status];
}

function ProposalStatus({ task, attempts, worldId, navigate }: Navigation & { task: AgentTask; attempts: AgentTask[] }) {
  const reply = task.conversation?.reply;
  const count = reply?.batchCount;
  const written = new Set<number>();
  const waiting = new Set<number>();
  for (const item of attempts) {
    const part = item.adoption?.batch;
    if (part === undefined) continue;
    if (item.receipt) written.add(part);
    if (item.status === 'waiting') waiting.add(part);
  }
  for (const part of written) waiting.delete(part);
  const overall = attempts.filter(item => item.adoption?.batch === undefined);
  const adopted = overall.find(item => item.receipt) ?? overall.at(-1);
  const suggestion = !task.adoption && (task.conversation?.mode === 'suggest' || reply?.reviewNotes?.length) && reply?.basedOnRevision !== undefined &&
    (reply.blueprint || reply.structure?.entries.length);
  return <div className="chat-results">
    {task.receipt && <p>{!task.conversation && task.title + ' · '}{writeStatus(task)}</p>}
    {task.status === 'completed' && !task.receipt && task.originalCommand && <p>{task.title} · {task.step}</p>}
    {!!count && <p>{count} 批 · {written.size} 批已写入{waiting.size > 0 && ' · ' + waiting.size + ' 批待授权'}</p>}
    {(adopted || suggestion) && <p>整体建议 · {adopted ? writeStatus(adopted) : '待采纳'}</p>}
    {adopted?.receipt && <TaskRecovery task={adopted} navigate={navigate} />}
    {suggestion && !adopted && !task.conversation?.workbench && <LocalLink href={pathFor(worldId, 'create', 'draft')} navigate={navigate}>在草案查看建议</LocalLink>}
    {(attempts.length > 0 || !!count) && <details>
      <summary>查看本轮详情</summary>
      {reply?.coverage !== undefined && <p>已读 {reply.coverage} 字符</p>}
      {reply?.candidateCount !== undefined && <p>{reply.candidateCount} 个候选条目（含同名）</p>}
      <ul>{attempts.map(item => <li key={item.id}>
        <LocalLink href={pathFor(worldId, 'tasks', item.id)} navigate={navigate}>{writeName(item)} · {writeStatus(item)}</LocalLink>
        {item.adoption?.batch !== undefined && <TaskRecovery task={item} navigate={navigate} />}
        {item.status === 'conflict' && <ConflictPanel task={item} />}
      </li>)}</ul>
    </details>}
  </div>;
}

export default function ChatTranscript({ tasks, files, entries, worldId, modelRevision, navigate, currentTask, followUp }: TranscriptProps) {
  const {t}=useLanguage();
  const { messages, owners, attempts } = useMemo(() => transcript(tasks), [tasks]);
  const paths = useMemo(() => new Map(files.filter(f => f.worldId === worldId).map(f => [f.id, f.path])), [files, worldId]);
  const titles = useMemo(() => new Map(entries.filter(e => e.worldId === worldId).map(e => [e.id, e.title])), [entries, worldId]);
  const runtime = useExternalStoreRuntime({ messages, convertMessage: convert, onNew: readOnly });
  const navigation = { worldId, navigate };
  return <AssistantRuntimeProvider runtime={runtime}>
    <ThreadPrimitive.Root className="chat-transcript">
      <ThreadPrimitive.Messages>{({ message }) => {
        const task = owners.get(message.id);
        if (!task) return null;
        if (message.role === 'user') return <MessagePrimitive.Root className="chat-message user-message" data-prompt-for={task.id}>
          <strong>你</strong><div className="live-notes"><MessagePrimitive.Parts /></div>
          <TurnSources task={task} paths={paths} titles={titles} {...navigation} />
        </MessagePrimitive.Root>;
        const agent = task.worldAgent;
        const query = agent?.executor === 'agents-sdk-v1' ? agent : undefined;
        const reply = task.adoption ? undefined : query?.reply?.message ?? task.conversation?.reply?.message ?? (query && task.partialReply);
        const complete = query?.reply?.message ?? task.conversation?.reply?.message;
        const completedCheck = agent?.executor === 'typescript-check-v1' && task.status === 'completed';
        return <section className="chat-result" data-result-for={task.id}>
          {reply && <MessagePrimitive.Root className="chat-message assistant-message">
            <strong>AI</strong>
            {query && <p className="wiki-note" role="note">{t(complete?'modelReply':'modelDraft')}</p>}
            <div className="live-notes"><MessagePrimitive.Parts components={complete ? { Text: ReplyText } : {}} /></div>
          </MessagePrimitive.Root>}
          {query?.reply && <>
            <WikiResult task={task} {...navigation} />
            {query.reply.wikiRevision ? <RevisionResult task={task} proposal={query.reply.wikiRevision} evidence={query.reply.evidence} {...navigation} />
              : <EvidenceList evidence={query.reply.evidence} navigate={navigate} />}
            <CheckProposal task={task} modelRevision={modelRevision} navigate={navigate} />
          </>}
          {completedCheck && <section className="assistant-task-state" data-task-id={task.id}>
            <p>检查已完成</p><CheckFindings task={task} compact />
            <CheckReceipts task={task} navigate={navigate} />
            <LocalLink href={pathFor(worldId, 'space', 'checks')} navigate={navigate}>在检查页查看</LocalLink>
          </section>}
          {!task.adoption && task.conversation?.workbench && <CreationProposal task={task} editable />}
          {task.adoption ? <p>{writeName(task)} · {writeStatus(task)}</p> :
            <ProposalStatus task={task} attempts={attempts.get(task.id) ?? []} {...navigation} />}
          {task.promptVersion && <TaskPrompts id={task.id}/>}
          <TaskRecovery task={task} navigate={navigate} />
          {task.status === 'conflict' && <ConflictPanel task={task} />}
          <div className="chat-result-actions">
            {task.id !== currentTask && !task.adoption && task.status !== 'completed' && <span>{statuses[task.status]}</span>}
            <LocalLink href={pathFor(worldId, 'tasks', task.id)} navigate={navigate}>在任务页查看</LocalLink>
            {reply && complete && <ReplyActions text={complete} followUp={followUp} />}
          </div>
        </section>;
      }}</ThreadPrimitive.Messages>
    </ThreadPrimitive.Root>
  </AssistantRuntimeProvider>;
}
