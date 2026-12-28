import { useRef, useState } from 'react';
import { ApiClientError } from '../../../client/index.ts';
import type { AgentAction, CollaborationView } from '../../../contracts/collaboration.ts';
import type { CreationRequest, SourceQuote } from '../../../contracts/creation-chat.ts';
import { ChatFileConflict, prepareChatUpload, saveChatUpload, type ChatUpload } from '../chat-upload.ts';
import { errorText, UncertainWorkspaceSave } from '../workspace-data.ts';
import type { QuestionAnswers } from '../components/question-card.tsx';
import type { DirectoryEntry } from '../../../contracts/workspace-read.ts';
import { chatWorld } from '../../../contracts/collaboration.ts';
import { api } from '../api.ts';

export type Quote = SourceQuote & { path: string; text: string; entryId?: string };
export const fileLimit = (phase?: CreationRequest['phase']) => phase ? 10000 : 12;
const quoteKey = (quote: SourceQuote) => [quote.worldId, quote.resourceId, quote.version, quote.start, quote.end].join(':');
const initial = { message: '', quotes: [] as Quote[], objectQuotes: [] as DirectoryEntry[], sessionId: '', mode: 'suggest' as CreationRequest['mode'], busy: false, error: '', answers: {} as Record<string, QuestionAnswers> };
export type ComposeTurn = { bodyEnabled?: boolean; materials?: CreationRequest['materials']; message: string; quotes: Quote[]; phase?: CreationRequest['phase']; authorizeWorld?: true;
  workbench?: true; fromComposer?: true; question?: { id: string; answers: QuestionAnswers } };
type Pending = { revision?: boolean; session?: Extract<AgentAction, { type: 'session.create' }>; task: Extract<AgentAction, { type: 'task.compose' | 'task.world-agent' }>; turn?: ComposeTurn };
export type CreationDraft = typeof initial & { previewTask?:string; reviewLimit?:number;search?: string; revisionDraft?: string; revisionKind?: 'entry' | 'body'; pending?: Pending; upload?: ChatUpload };

export { chatWorld };

export function currentConversation(worldId: string, draft: CreationDraft, view?: CollaborationView) {
  if (draft.pending) return draft.pending.task.sessionId;
  if (draft.sessionId) return draft.sessionId;
  const known = new Set(view?.tasks.filter(task => chatWorld(task) === worldId).map(task => task.sessionId));
  return view?.sessions.findLast(session => known.has(session.id))?.id ?? '';
}

export function useCreationChat() {
  const [drafts, setDrafts] = useState<Record<string, CreationDraft>>({});
  const working = useRef(new Set<string>());
  const edit = (worldId: string, change: Partial<CreationDraft>) => setDrafts(previous => ({ ...previous, [worldId]: { ...previous[worldId] ?? initial, ...change } }));
  const draft = (worldId: string): CreationDraft => drafts[worldId] ?? initial;
  async function attachFiles(worldId: string, limit: number, files?: File[]) {
    const current = draft(worldId);
    if (!worldId || current.pending || current.busy || working.current.has(worldId) || (files && current.upload)) return;
    const selected = files ?? current.upload?.files;
    if (!selected?.length) return;
    working.current.add(worldId);
    const progress = (text: string) => edit(worldId, { upload: { files: selected, progress: text } });
    let prepared = current.upload?.prepared;
    edit(worldId, { error: '' });
    progress('正在核对空间资料…');
    try {
      prepared ??= await prepareChatUpload(worldId, selected, current.quotes, limit, progress);
      progress('正在保存并核对版本…');
      await saveChatUpload(worldId, prepared);
      const quotes = new Map(current.quotes.map(item => [quoteKey(item), item]));
      for (const item of prepared.quotes) quotes.set(quoteKey(item), item);
      edit(worldId, { quotes: [...quotes.values()], upload: undefined });
    } catch (cause) {
      edit(worldId, { upload: { files: selected, progress: '', failure: errorText(cause),
        retryable: !(cause instanceof ChatFileConflict || cause instanceof ApiClientError && cause.status >= 400 && cause.status < 500),
        prepared: cause instanceof UncertainWorkspaceSave ? prepared : undefined } });
    } finally { working.current.delete(worldId); }
  }
  async function send(worldId: string, worldName: string, sessionId: string, modelRevision: number, act: (action: AgentAction) => Promise<unknown>, mode?: CreationRequest['mode'], turn?: ComposeTurn, worldAgent = false) {
    const current = draft(worldId);
    const search = worldAgent && current.search !== undefined;
    const revision = worldAgent && !turn && !search && current.revisionDraft !== undefined;
    const message = turn?.message ?? (search ? current.search! : revision ? current.revisionDraft! : current.message);
    if (!worldId || current.upload || working.current.has(worldId) || turn && current.pending || !current.pending && turn?.phase!=='foundation' && !message.trim()) return;
    const quotes = turn?.quotes ?? (search || revision ? [] : current.quotes);
    const reviewLimit=worldAgent&&!turn&&!search&&!revision?current.reviewLimit:undefined;
    const limit = reviewLimit!==undefined?100:fileLimit(turn?.phase);
    if(!current.pending&&reviewLimit!==undefined&&(!quotes.length||current.objectQuotes.length||!Number.isInteger(reviewLimit)||reviewLimit<3||reviewLimit>10000)){
      edit(worldId,{error:'逐份核对请只引用空间资料，累计上限填 3 到 10000 之间的整数。'});
      return;
    }
    if (!current.pending && quotes.length > limit) {
      edit(worldId, { error: '本轮最多引用 ' + limit + ' 份材料，请移除部分引用后再发送。' });
      return;
    }
    if (!current.pending && worldAgent) {
      const seen = new Set<string>();
      for (const quote of quotes) {
        if (seen.has(quote.resourceId)) {
          edit(worldId, { error: '普通问答中「' + quote.path + '」只能引用一次，请保留一个版本或选段。' });
          return;
        }
        if (quote.start !== undefined && quote.end !== undefined && quote.end - quote.start > 6000) {
          edit(worldId, { error: '普通问答每个选段最多 6000 字，请缩短「' + quote.path + '」的选段。' });
          return;
        }
        seen.add(quote.resourceId);
      }
    }
    working.current.add(worldId);
    const session = sessionId ? undefined : { type: 'session.create' as const, id: crypto.randomUUID(), name: worldName.slice(0, 90) + ' · 共创' };
    let pending = current.pending;
    edit(worldId, { busy: true, error: '' });
    try {
      if (!pending) {
        const identity = { id: crypto.randomUUID(), sessionId: session?.id ?? sessionId };
        const task: Pending['task'] = worldAgent ? {
          type: 'task.world-agent', ...identity, request: { worldId, prompt: message.trim(), ...(search ? { searchOnly: true } : {}), expectedModelRevision: modelRevision,
            reviewLimit,delivery: search || reviewLimit!==undefined ? 'read' : revision || quotes.some(q => q.start !== undefined) ? 'preview' : 'delegate',
            sources: quotes.map(({ resourceId, version, start, end }) => ({ resourceId, version,
              ...(start !== undefined && end !== undefined ? { range: { start, end } } : {}),
            })),
            objects: search || revision ? [] : await Promise.all(current.objectQuotes.map(async ({ id }) => {
              const entry = await api.entry(worldId, id);
              return { id, version: Number(entry.object.fields['sys.version']?.[0]) };
            })),
          },
        } : { type: 'task.compose', ...identity, authorizeWorld: turn?.authorizeWorld,
          request: { worldId, prompt: message.trim(), phase: turn?.phase, bodyEnabled: turn?.bodyEnabled, materials: turn?.materials, mode: mode ?? current.mode, expectedModelRevision: modelRevision,
            ...(turn?.workbench ? { workbench: true, entryIds: current.objectQuotes.map(item => item.id) } : {}),
            quotes: quotes.map(({ path: _path, text: _text, entryId: _entryId, ...item }) => item) } };
        pending = { session, task, turn, revision };
      }
      edit(worldId, { pending, ...(pending.task.type === 'task.compose' ? { mode: pending.task.request.mode } : {}) });
      if (pending.session) await act(pending.session);
      await act(pending.task);
      const question = pending.turn?.question;
      const clear = pending.revision ? { revisionDraft: undefined, revisionKind: undefined } : pending.task.type === 'task.world-agent' && pending.task.request.searchOnly
        ? { search: undefined }
        : !pending.turn || pending.turn.fromComposer ? { message: '', quotes: [], objectQuotes: [],reviewLimit:undefined } : {};
      edit(worldId, { sessionId: pending.task.sessionId, ...clear,
        ...(pending.task.type === 'task.compose' && pending.task.request.phase ? { previewTask:pending.task.id } : {}),
        ...(question ? { answers: { ...current.answers, [question.id]: { ...question.answers, submitted: true } } } : {}),
        pending: undefined, busy: false });
    } catch (error) {
      const rejected = error instanceof ApiClientError && (error.status >= 400 && error.status < 500 || ['MODEL_NOT_CONFIGURED', 'MODEL_CREDENTIALS', 'WORLD_AGENT_DISABLED'].includes(error.code));
      edit(worldId, { error: errorText(error), pending: rejected ? undefined : pending, busy: false });
    } finally { working.current.delete(worldId); }
  }
  return {
    draft, edit, send, attachFiles, dirty: Object.values(drafts).some(value => value.revisionDraft?.trim() || value.search?.trim() || value.message.trim() || value.quotes.length > 0 || value.objectQuotes.length > 0 || value.pending || value.upload),
    addObjects(worldId: string, entries: DirectoryEntry[]) {
      const current = draft(worldId);
      if (!current.pending && !current.busy && !current.upload) edit(worldId, { objectQuotes: [...new Map([...current.objectQuotes, ...entries].map(item => [item.id, item])).values()].slice(0, 12) });
    },
    addQuote(quote: Quote) {
      const current = draft(quote.worldId);
      if (!current.pending && !current.busy && !current.upload && !current.quotes.some(existing => quoteKey(existing) === quoteKey(quote))) edit(quote.worldId, { quotes: [...current.quotes, quote] });
    },
    removeQuote(worldId: string, item: Quote) { edit(worldId, { quotes: draft(worldId).quotes.filter(other => quoteKey(item) !== quoteKey(other)) }); },
  };
}
