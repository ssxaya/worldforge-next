import {useLanguage} from '../language.tsx';
import { RevisionEvidence } from './revision-evidence.tsx';
import type { HistoryRecord } from '../../../contracts/workspace.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { api } from '../api.ts';
import { useWorkspaceRead } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { ConflictPanel } from './conflict-panel.tsx';
import {Button} from './ui/button.tsx';
export function HistoryStatus({loading,error,retry}:{loading:boolean;error?:string;retry:()=>void}){
  const {t}=useLanguage();
  return error?<p role="alert">{t('failed')} <Button size="sm" variant="outline" onClick={retry}>{t('retry')}</Button></p>
    :loading?<p role="status">{t('busy')}</p>:null;
}
import { RecoveryButton } from './recovery.tsx';

export function HistoryActions({ record, worldId }: { record: HistoryRecord; worldId: string }) {
  const {t}=useLanguage();
  const { view } = useLiveCollaboration();
  const task = view?.tasks.find(item => item.id === record.taskId);
  const sessionId = record.sessionId ?? task?.sessionId;
  const session = view?.sessions.find(item => item.id === sessionId);
  const parent = view?.tasks.find(t => t.id === task?.wikiEdit?.proposalId)?.worldAgent;
  const evidence = parent?.executor === 'agents-sdk-v1' ? parent.reply?.evidence : undefined;
  const origin=t('revision',{revision:record.revision});
  const props = { worldId, origin };
  return <div className="recovery-history">
    <p>{record.actor === 'user' ? t('manual') : task?.title ?? t('agent')}
      {record.batch !== undefined && ' · '+t('batch',{n:record.batch+1})}
      {record.candidateVersion && ' · '+t('rework',{id:record.candidateVersion.slice(0,8)})}
      {record.actor === 'agent' && ' · '+t('session',{name:session?.name??sessionId?.slice(0,8)??t('unknown')})}
    </p>
    {record.resolution?.map((line, index) => <p key={index}>{line}</p>)}
    {!!record.sources?.length && <p> {t('sources',{citations:t('items',{count:record.sources.filter(s=>s.usage==='citation').length}),
      reads:t('items',{count:record.sources.filter(s=>s.usage==='read').length})})}</p>}
    {record.sources?.map((s,i) => {
      if (s.start === undefined || s.end === undefined) return null;
      const label = s.usage === 'citation' ? t('citation') : t('read');
      const source = evidence?.find(e => e.worldId === worldId && e.resourceId === s.id && e.version === s.version && e.start === s.start && e.end === s.end);
      return source ? <RevisionEvidence key={i} source={source} label={label} />
        : <p key={i}>{label} · v{s.version} · {t('range',{start:s.start+1,end:s.end})}</p>;
    })}
    {record.taskId && <a href={pathFor(worldId, 'tasks', record.taskId)}>{t('task')}</a>}
    <div className="recovery-actions">
      <RecoveryButton {...props} label={t('undoOperation')} scope={{ kind: 'operation', id: record.operationId }} />
      <RecoveryButton {...props} label={t('undoPart')} scope={{ kind: 'operation', id: record.operationId }} partial />
      {record.taskId && <RecoveryButton {...props} label={t('undoTask')} scope={{ kind: 'task', id: record.taskId }} />}
      {sessionId && <RecoveryButton worldId={worldId} origin={t('session',{name:session?.name??sessionId.slice(0,8)})}
        label={t('undoSession')} scope={{ kind: 'session', id: sessionId }} />}
      <RecoveryButton worldId={worldId} origin={t('versionScope',{revision:record.revision})}
        label={t('undoVersion')} scope={{ kind: 'version', revision: record.revision }} />
    </div>
  </div>;
}

export function WorldHistory({ worldId, revision, active, selected }: {
  worldId: string; revision: number; active: boolean; selected?: number;
}) {
  const {t,date}=useLanguage();
  const { view } = useLiveCollaboration();
  const activity = useWorkspaceRead(worldId, () => api.activity({ worldId }), active, revision);
  const records = activity.data?.records ?? [];
  const revisions = new Map(records.map(row => [row.operationId, row.revision]));
  const focused = records.find(row => row.revision === selected);
  const conflicts = view?.tasks.filter(task => task.status === 'conflict' &&
    (task.wikiEdit?.worldId ?? task.command?.worldId ?? task.conversation?.worldId) === worldId);
  return <section className="recovery-log" aria-label={t('historyTitle')}>
    <h2>{t('historyTitle')}</h2>
    {conflicts?.map(task => <ConflictPanel key={task.id} task={task} />)}
    <HistoryStatus {...activity} />
    {activity.data && !records.length && <p>{t('emptyHistory')}</p>}
    {selected !== undefined && !focused && activity.data && <p>{t('noRevision',{revision:selected})}</p>}
    {(focused ? [focused, ...records.filter(row => row !== focused)] : records).map(record =>
      <details key={record.operationId} data-revision={record.revision} open={focused === record || undefined}>
        <summary>{t('revision',{revision:record.revision})} · {record.recovery ? t('restore') : record.actor === 'user' ? t('manual') : t('agent')}
          {' · ' + date(record.createdAt)}</summary>
        {record.recovery && <p>{t('restoredFrom')} {record.recovery.operations.map(id => {
          const revision = revisions.get(id);
          return revision ? <a key={id} href={pathFor(worldId, 'history', 'changes', revision)}>{t('revision',{revision})} </a> : t('unknown')+' ';
        })}</p>}
        <HistoryActions record={record} worldId={worldId} />
      </details>)}
  </section>;
}
