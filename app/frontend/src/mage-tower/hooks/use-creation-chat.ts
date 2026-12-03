import { useRef, useState } from 'react';
import { ApiClientError } from '../../../../client/index.ts';
import type { AgentAction } from '../../../../contracts/collaboration.ts';
import type { CreationRequest, SourceQuote } from '../../../../contracts/creation-chat.ts';
import { errorText } from '../workspace-data.ts';

export type Quote = SourceQuote & { path: string; text: string };
const quoteKey = (quote: SourceQuote) => [quote.worldId, quote.resourceId, quote.version, quote.start, quote.end].join(':');
const initial = { message: '', quotes: [] as Quote[], sessionId: '', mode: 'suggest' as CreationRequest['mode'], busy: false, error: '' };
type Pending = { session?: Extract<AgentAction, { type: 'session.create' }>; task: Extract<AgentAction, { type: 'task.compose' }> };
export type CreationDraft = typeof initial & { pending?: Pending };

export function useCreationChat() {
  const [drafts, setDrafts] = useState<Record<string, CreationDraft>>({});
  const working = useRef(new Set<string>());
  const edit = (worldId: string, change: Partial<CreationDraft>) => setDrafts(previous => ({ ...previous, [worldId]: { ...previous[worldId] ?? initial, ...change } }));
  const draft = (worldId: string): CreationDraft => drafts[worldId] ?? initial;
  async function send(worldId: string, worldName: string, sessionId: string, modelRevision: number, act: (action: AgentAction) => Promise<unknown>, mode?: CreationRequest['mode']) {
    const current = draft(worldId);
    if (!worldId || working.current.has(worldId) || !current.message.trim()) return;
    working.current.add(worldId);
    const session = sessionId ? undefined : { type: 'session.create' as const, id: crypto.randomUUID(), name: worldName.slice(0, 90) + ' · 共创' };
    const pending: Pending = current.pending ?? {
      session,
      task: { type: 'task.compose', id: crypto.randomUUID(), sessionId: session?.id ?? sessionId,
        request: { worldId, prompt: current.message.trim(), mode: mode ?? current.mode, expectedModelRevision: modelRevision,
          quotes: current.quotes.map(({ path: _path, text: _text, ...item }) => item) } },
    };
    edit(worldId, { pending, mode: pending.task.request.mode, busy: true, error: '' });
    try {
      if (pending.session) await act(pending.session);
      await act(pending.task);
      edit(worldId, { sessionId: pending.task.sessionId, message: '', quotes: [], pending: undefined, busy: false });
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
