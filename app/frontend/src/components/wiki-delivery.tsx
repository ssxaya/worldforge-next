import { useContext } from 'react';
import { operations, type AgentTask, type CollaborationView } from '../../../contracts/collaboration.ts';
import { pathFor } from '../world.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { RevisionContext } from './revision-context.ts';
import { TaskRecovery } from './recovery.tsx';
import { operationLabels } from './task-permission.tsx';
import { Button } from './ui/button.tsx';

export function wikiAttempt(task: AgentTask, view?: CollaborationView) {
  const work = task.worldAgent?.executor === 'agents-sdk-v1' ? task.worldAgent : undefined;
  const executionId = work?.delegation?.executionId;
  const attempt = view?.tasks.findLast(t => t.sessionId === task.sessionId && t.wikiEdit?.proposalId === task.id &&
    (!executionId || t.id === executionId));
  const editable = !executionId && work?.delegation?.kind !== 'read' &&
    (!attempt || attempt.status === 'cancelled' || Boolean(work?.reply?.wikiRevision && attempt.status === 'failed'));
  return { attempt, editable };
}

function status(task: AgentTask) {
  if (task.receipt) return '已写入 · 版本 ' + task.receipt.revision;
  switch (task.status) {
    case 'waiting': return '等你授权 · 尚未保存';
    case 'blocked': return '未执行 · 权限禁止';
    case 'cancelled': return '已取消 · 未执行';
    case 'completed': return '未收到写入回执 · 请核对任务';
    case 'conflict':
    case 'failed': return '未完成 · ' + (task.error || task.step);
    default: return task.step;
  }
}

export function TaskPolicy({ task }: { task: AgentTask }) {
  const policy = task.policy;
  if (!policy) return null;
  return <details>
    <summary>本次权限 · 启动时的设置</summary>
    <p>{{ respond:'按我的指令进行', suggest:'主动提出建议', advance:'在授权内主动推进' }[policy.initiative]} ·
      {{ organize:'整理已有内容', expand:'允许补充与完善', create:'积极参与构思' }[policy.contribution]}</p>
    <ul>{operations.map(op => {
      const rule = policy.configured ? policy.permissions[op] : 'ask';
      const permission = task.fullWorldGrant ? '本世界会话全部授权' :
        rule !== 'deny' && task.operationGrants?.includes(op) ? '会话同类授权' :
        { allow: '允许', ask: '询问', deny: '禁止' }[rule];
      const temporary = task.grants.filter(grant => grant.startsWith(op + ':')).length;
      return <li key={op}>{operationLabels[op]} · {permission}{temporary > 0 && ' · 本任务另获 ' + temporary + ' 项许可'}</li>;
    })}</ul>
    <p>保护内容需单独授权。收回会话授权只影响未启动的任务。</p>
  </details>;
}

export function WikiDelivery({ task, attempt, worldId, navigate }: {
  task: AgentTask; attempt?: AgentTask; worldId: string; navigate(path: string): void;
}) {
  const context = useContext(RevisionContext);
  const { unverified, verifyReceipt } = useLiveCollaboration();
  const decision = task.worldAgent?.executor === 'agents-sdk-v1' ? task.worldAgent.delegation : undefined;
  const href = pathFor(worldId, 'history', 'changes', attempt?.receipt?.revision);
  return <>
    <p role="status">{attempt ? status(attempt) : decision?.executionId ? '等待执行回执' :
      '仅建议 · ' + (decision?.reason || '尚未写入')}</p>
    <TaskPolicy task={attempt ?? task} />
    {attempt && <a className="source-link" href={pathFor(worldId, 'tasks', attempt.id)}>查看执行任务</a>}
    {attempt?.receipt && <>
      {unverified[attempt.id] === 'failed' && <div>
        <p role="alert">已写入，核对未完成。请检查历史记录的读取权限。</p>
        <Button size="sm" variant="outline" onClick={() => void verifyReceipt(attempt)}>重新核对回执</Button>
      </div>}
      {attempt.wikiEdit && context?.dirty(attempt.wikiEdit.entryId) && <p>条目已有新版本。未保存的手稿已保留，请对照历史核对。</p>}
      <a className="source-link" href={href} onClick={event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault(); navigate(href);
      }}>查看本次历史</a>
      <TaskRecovery task={attempt} navigate={navigate} />
    </>}
  </>;
}
