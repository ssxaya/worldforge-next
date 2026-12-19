import { RevisionEvidence } from './revision-evidence.tsx';
import type { HistoryRecord } from '../../../contracts/workspace.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { api } from '../api.ts';
import { useWorkspaceRead } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { ConflictPanel } from './conflict-panel.tsx';
import { ReadStatus } from './live-workspace.tsx';
import { RecoveryButton } from './recovery.tsx';

export function HistoryActions({ record, worldId }: { record: HistoryRecord; worldId: string }) {
  const { view } = useLiveCollaboration();
  const task = view?.tasks.find(item => item.id === record.taskId);
  const sessionId = record.sessionId ?? task?.sessionId;
  const session = view?.sessions.find(item => item.id === sessionId);
  const parent = view?.tasks.find(t => t.id === task?.wikiEdit?.proposalId)?.worldAgent;
  const evidence = parent?.executor === 'agents-sdk-v1' ? parent.reply?.evidence : undefined;
  const origin = '修订 ' + record.revision;
  const props = { worldId, origin };
  return <div className="recovery-history">
    <p>{record.actor === 'user' ? '手工操作' : task?.title ?? '协作任务'}
      {record.batch !== undefined && ' · 第 ' + (record.batch + 1) + ' 批'}
      {record.candidateVersion && ' · 返工版 ' + record.candidateVersion.slice(0, 8)}
      {record.actor === 'agent' && ' · 会话 ' + (session?.name ?? sessionId?.slice(0, 8) ?? '未知')}
    </p>
    {record.resolution?.map((line, index) => <p key={index}>{line}</p>)}
    {!!record.sources?.length && <p>引用 {record.sources.filter(source => source.usage === 'citation').length} 项 ·
      仅阅读 {record.sources.filter(source => source.usage === 'read').length} 项</p>}
    {record.sources?.map((s,i) => {
      if (s.start === undefined || s.end === undefined) return null;
      const label = s.usage === 'citation' ? '采纳依据' : '仅查阅';
      const source = evidence?.find(e => e.worldId === worldId && e.resourceId === s.id && e.version === s.version && e.start === s.start && e.end === s.end);
      return source ? <RevisionEvidence key={i} source={source} label={label} />
        : <p key={i}>{label} · v{s.version} · 字符 {s.start+1}–{s.end}</p>;
    })}
    {record.taskId && <a href={pathFor(worldId, 'tasks', record.taskId)}>查看原任务</a>}
    <div className="recovery-actions">
      <RecoveryButton {...props} label="撤回本次操作" scope={{ kind: 'operation', id: record.operationId }} />
      <RecoveryButton {...props} label="撤回部分修改" scope={{ kind: 'operation', id: record.operationId }} partial />
      {record.taskId && <RecoveryButton {...props} label="撤回任务" scope={{ kind: 'task', id: record.taskId }} />}
      {sessionId && <RecoveryButton worldId={worldId} origin={'会话 ' + (session?.name ?? sessionId.slice(0, 8))}
        label="撤回整个会话" scope={{ kind: 'session', id: sessionId }} />}
      <RecoveryButton worldId={worldId} origin={'恢复到修订 ' + record.revision + ' 完成时，涉及当前世界之后的全部修改'}
        label="恢复世界至此版本" scope={{ kind: 'version', revision: record.revision }} />
    </div>
  </div>;
}

export function WorldHistory({ worldId, revision, active, selected }: {
  worldId: string; revision: number; active: boolean; selected?: number;
}) {
  const { view } = useLiveCollaboration();
  const activity = useWorkspaceRead(worldId, () => api.activity({ worldId }), active, revision);
  const records = activity.data?.records ?? [];
  const revisions = new Map(records.map(row => [row.operationId, row.revision]));
  const focused = records.find(row => row.revision === selected);
  const conflicts = view?.tasks.filter(task => task.status === 'conflict' &&
    (task.wikiEdit?.worldId ?? task.command?.worldId ?? task.conversation?.worldId) === worldId);
  return <section className="recovery-log" aria-label="世界修改记录">
    <h2>世界修改记录</h2>
    {conflicts?.map(task => <ConflictPanel key={task.id} task={task} />)}
    <ReadStatus {...activity} />
    {selected !== undefined && !focused && activity.data && <p>未找到修订 {selected}，请核对世界和读取权限。</p>}
    {(focused ? [focused, ...records.filter(row => row !== focused)] : records).map(record =>
      <details key={record.operationId} data-revision={record.revision} open={focused === record || undefined}>
        <summary>修订 {record.revision} · {record.recovery ? '恢复修改' : record.actor === 'user' ? '手工操作' : '协作任务'}
          {' · ' + new Date(record.createdAt).toLocaleString()}</summary>
        {record.recovery && <p>恢复来源 {record.recovery.operations.map(id => {
          const revision = revisions.get(id);
          return revision ? <a key={id} href={pathFor(worldId, 'history', 'changes', revision)}>修订 {revision} </a> : '未知 ';
        })}</p>}
        <HistoryActions record={record} worldId={worldId} />
      </details>)}
  </section>;
}
