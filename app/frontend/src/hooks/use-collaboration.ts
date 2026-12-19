import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { AgentAction, AgentTask, CollaborationView } from '../../../contracts/collaboration.ts';
import { api } from '../api.ts';
import { errorText } from '../workspace-data.ts';

export function useCollaboration(enabled: boolean, changed: () => void) {
  const [view, setView] = useState<CollaborationView>();
  const [connection, setConnection] = useState<'opening' | 'connected' | 'offline'>('opening');
  const [error, setError] = useState('');
  const [generation, retry] = useState(0);
  const latest = useRef<CollaborationView | undefined>(undefined);
  const [unverified, setUnverified] = useState<Record<string, 'checking' | 'failed'>>({});
  const inProgress = useRef(new Set<string>());
  const refreshWorkspace = useRef(changed);
  refreshWorkspace.current = changed;
  async function verifyReceipt({ id, wikiEdit, receipt, sessionId }: AgentTask) {
    if (!wikiEdit || !receipt || inProgress.current.has(id)) return;
    inProgress.current.add(id);
    setUnverified(previous => ({ ...previous, [id]: 'checking' }));
    try {
      const { records } = await api.activity({ worldId: wikiEdit.worldId, sessionId, taskId: id, operationId: receipt.operationId });
      if (records.length !== 1 || records[0]?.revision !== receipt.revision || records[0].proposalId !== wikiEdit.proposalId)
        throw new Error('未匹配到本次修改');
      setUnverified(previous => {
        const next = { ...previous };
        delete next[id];
        return next;
      });
    } catch {
      setUnverified(previous => ({ ...previous, [id]: 'failed' }));
    } finally {
      inProgress.current.delete(id);
    }
  }
  function receive(next: CollaborationView) {
    const previous = latest.current;
    if (previous && next.eventId < previous.eventId) return;
    latest.current = next;
    setView(next);
    if (!previous) return;
    const known = new Set(previous.tasks.map(task => task.receipt?.operationId));
    const writes = next.tasks.filter(task => task.receipt && !known.has(task.receipt.operationId));
    if (!writes.length) return;
    refreshWorkspace.current();
    for (const task of writes) if (task.wikiEdit) void verifyReceipt(task);
  }
  const subscribe = enabled || view?.tasks.some(task => (task.worldAgent || task.wikiEdit) &&
    ['queued', 'running', 'waiting', 'blocked'].includes(task.status));
  useEffect(() => {
    if (!subscribe) return;
    let open = true;
    setConnection('opening');
    setError('');
    const stop = api.subscribeCollaboration(next => {
      receive(next);
      setError('');
    }, connected => setConnection(connected ? 'connected' : 'offline'));
    api.collaboration().then(next => { if (open) receive(next); }, cause => { if (open) setError(errorText(cause)); });
    return () => { open = false; stop(); };
  }, [subscribe, generation]);
  async function act(action: AgentAction) {
    const next = await api.agentAction(action);
    receive(next);
    return next;
  }
  return { view, connection, error, act, unverified, verifyReceipt, retry: () => retry(next => next + 1) };
}

export const CollaborationContext = createContext<ReturnType<typeof useCollaboration> | null>(null);
export function useLiveCollaboration() {
  const collaboration = useContext(CollaborationContext);
  if (!collaboration) throw new Error('缺少协作上下文。');
  return collaboration;
}
