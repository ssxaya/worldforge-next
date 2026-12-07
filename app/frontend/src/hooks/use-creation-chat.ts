import { useRef, useState } from 'react';
import { ApiClientError } from '../../../client/index.ts';
import type { AgentAction, CollaborationView } from '../../../contracts/collaboration.ts';
import type { CreationRequest, SourceQuote } from '../../../contracts/creation-chat.ts';
import { errorText } from '../workspace-data.ts';
import type { QuestionAnswers } from '../components/question-card.tsx';

export type Quote = SourceQuote & { path: string; text: string };
const quoteKey = (quote: SourceQuote) => [quote.worldId, quote.resourceId, quote.version, quote.start, quote.end].join(':');
const initial = { message: '', quotes: [] as Quote[], sessionId: '', mode: 'suggest' as CreationRequest['mode'], busy: false, error: '', answers: {} as Record<string, QuestionAnswers> };
export type ComposeTurn = { message: string; quotes: Quote[]; phase?: CreationRequest['phase']; authorizeWorld?: true;
  fromComposer?: true; question?: { id: string; answers: QuestionAnswers } };
type Pending = { session?: Extract<AgentAction, { type: 'session.create' }>; task: Extract<AgentAction, { type: 'task.compose' }>; turn?: ComposeTurn };
export type CreationDraft = typeof initial & { pending?: Pending };

export function currentConversation(worldId: string, draft: CreationDraft, view?: CollaborationView) {
  if (draft.pending) return draft.pending.task.sessionId;
  if (draft.sessionId) return draft.sessionId;
  const known = new Set(view?.tasks.filter(task => task.conversation?.worldId === worldId).map(task => task.sessionId));
  return view?.sessions.findLast(session => known.has(session.id))?.id ?? '';
}

export function useCreationChat() {
  const [drafts, setDrafts] = useState<Record<string, CreationDraft>>({});
  const working = useRef(new Set<string>());
  const edit = (worldId: string, change: Partial<CreationDraft>) => setDrafts(previous => ({ ...previous, [worldId]: { ...previous[worldId] ?? initial, ...change } }));
  const draft = (worldId: string): CreationDraft => drafts[worldId] ?? initial;
  async function send(worldId: string, worldName: string, sessionId: string, modelRevision: number, act: (action: AgentAction) => Promise<unknown>, mode?: CreationRequest['mode'], turn?: ComposeTurn) {
    const current = draft(worldId);
    const message = turn?.message ?? current.message;
    if (!worldId || working.current.has(worldId) || turn && current.pending || !current.pending && !message.trim()) return;
    const quotes = turn?.quotes ?? current.quotes;
    if (!current.pending && quotes.length > 12) {
      edit(worldId, { error: '本轮最多引用 12 份材料，请移除部分引用后再发送。' });
      return;
    }
    working.current.add(worldId);
    const session = sessionId ? undefined : { type: 'session.create' as const, id: crypto.randomUUID(), name: worldName.slice(0, 90) + ' · 共创' };
    const pending: Pending = current.pending ?? {
      session, turn,
      task: { type: 'task.compose', id: crypto.randomUUID(), sessionId: session?.id ?? sessionId, authorizeWorld: turn?.authorizeWorld,
        request: { worldId, prompt: message.trim(), phase: turn?.phase, mode: mode ?? current.mode, expectedModelRevision: modelRevision,
          quotes: quotes.map(({ path: _path, text: _text, ...item }) => item) } },
    };
    edit(worldId, { pending, mode: pending.task.request.mode, busy: true, error: '' });
    try {
      if (pending.session) await act(pending.session);
      await act(pending.task);
      const question = pending.turn?.question;
      edit(worldId, { sessionId: pending.task.sessionId, ...(!pending.turn || pending.turn.fromComposer ? { message: '', quotes: [] } : {}),
        ...(question ? { answers: { ...current.answers, [question.id]: { ...question.answers, submitted: true } } } : {}),
        pending: undefined, busy: false });
    } catch (error) {
      const rejected = error instanceof ApiClientError && (error.status >= 400 && error.status < 500 || ['MODEL_NOT_CONFIGURED', 'MODEL_CREDENTIALS'].includes(error.code));
      edit(worldId, { error: errorText(error), pending: rejected ? undefined : pending, busy: false });
    } finally { working.current.delete(worldId); }
  }
  return {
    draft, edit, send, dirty: Object.values(drafts).some(value => value.message.trim() || value.quotes.length > 0 || value.pending),
    addQuote(quote: Quote) {
      const current = draft(quote.worldId);
      if (!current.pending && !current.quotes.some(existing => quoteKey(existing) === quoteKey(quote))) edit(quote.worldId, { quotes: [...current.quotes, quote] });
    },
    removeQuote(worldId: string, item: Quote) { edit(worldId, { quotes: draft(worldId).quotes.filter(other => quoteKey(item) !== quoteKey(other)) }); },
  };
}
