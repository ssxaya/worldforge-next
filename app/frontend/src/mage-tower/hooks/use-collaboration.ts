import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { AgentAction, CollaborationView } from '../../../../contracts/collaboration.ts';
import { api } from '../../api.ts';
import { errorText } from '../workspace-data.ts';

export function useCollaboration(enabled: boolean, changed: () => void) {
  const [view, setView] = useState<CollaborationView>();
  const [connection, setConnection] = useState<'opening' | 'connected' | 'offline'>('opening');
  const [error, setError] = useState('');
  const [generation, retry] = useState(0);
  const latest = useRef<CollaborationView | undefined>(undefined);
  const refreshWorkspace = useRef(changed);
  refreshWorkspace.current = changed;
  function receive(next: CollaborationView) {
    const previous = latest.current;
    if (previous && next.eventId < previous.eventId) return;
    latest.current = next;
    setView(next);
    if (previous && next.tasks.some(task => task.receipt && !previous.tasks.some(old => old.receipt?.operationId === task.receipt?.operationId))) {
      refreshWorkspace.current();
    }
  }
  useEffect(() => {
    if (!enabled) return;
    let open = true;
    setConnection('opening');
    setError('');
    const stop = api.subscribeCollaboration(next => {
      receive(next);
      setError('');
    }, connected => setConnection(connected ? 'connected' : 'offline'));
    api.collaboration().then(next => { if (open) receive(next); }, cause => { if (open) setError(errorText(cause)); });
    return () => { open = false; stop(); };
  }, [enabled, generation]);
  async function act(action: AgentAction) {
    const next = await api.agentAction(action);
    receive(next);
    return next;
  }
  return { view, connection, error, act, retry: () => retry(next => next + 1) };
}

export const CollaborationContext = createContext<ReturnType<typeof useCollaboration> | null>(null);
export function useLiveCollaboration() {
  const collaboration = useContext(CollaborationContext);
  if (!collaboration) throw new Error('缺少协作上下文。');
  return collaboration;
}
