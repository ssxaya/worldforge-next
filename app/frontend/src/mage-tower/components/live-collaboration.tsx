import { forwardRef, useRef, useState } from 'react';
import type { AgentAction, AgentTask, Target } from '../../../../contracts/collaboration.ts';
import { PolicyForm } from '../../CollaborationPanel.tsx';
import { useDirtyGuard, type DirtyHandle } from '../../hooks/useDirtyGuard.ts';
import { api } from '../../api.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { errorText, useWorkspaceRead } from '../workspace-data.ts';
import { ReadStatus } from './live-world.tsx';
import { ModelSettingsPanel } from './live-model-settings.tsx';
import { pathFor } from '../world.ts';
import { CreationProposal, ProposedStructure } from './creation-proposal.tsx';

const statuses: Record<AgentTask['status'], string> = {
  queued: '排队中', running: '执行中', waiting: '等待授权', blocked: '权限禁止',
  paused: '已暂停', interrupted: '等待继续', conflict: '资料有冲突',
  failed: '执行失败', completed: '已完成', cancelled: '已取消',
};
const operationLabels = { read: '读取', create: '创建', modify: '修改', delete: '删除', save: '保存', apply: '应用成果' };

export function CollaborationStatus() {
  const { view, connection, error, retry } = useLiveCollaboration();
  return <ReadStatus loading={!view && connection === 'opening'} error={error || (connection === 'offline' ? '协作连接暂时中断。' : undefined)} retry={retry} />;
}

export const LiveCollaborationSettings = forwardRef<DirtyHandle, { worldId?: string; revision: number; active: boolean; changed(): void }>(function LiveCollaborationSettings({ worldId, revision, active, changed }, ref) {
  const { view, act } = useLiveCollaboration();
  const [scope, setScope] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [protectionKind, setProtectionKind] = useState<Target['kind']>('object');
  const [targetId, setTargetId] = useState('');
  const [objectId, setObjectId] = useState('');
  const sessionId = useRef<string | undefined>(undefined);
  const policyForm = useRef<DirtyHandle>(null);
  const modelForm = useRef<DirtyHandle>(null);
  useDirtyGuard(ref, () => busy || Boolean(name || policyForm.current?.dirty() || modelForm.current?.dirty() || targetId));
  const directory = useWorkspaceRead(worldId ?? '', () => api.directory(worldId!), active, revision);
  const root = useWorkspaceRead(worldId ?? '', () => api.entry(worldId!, worldId!), active, revision);
  const policy = scope ? view?.sessions.find(session => session.id === scope)?.policy : view?.defaults;
  const entries = directory.data?.entries ?? [];
  const definitions = (root.data?.definitions ?? []).filter(definition => !definition.system);
  const resources = (root.data?.resources ?? []).filter(resource => resource.worldId === worldId);
  const options = protectionKind === 'object' ? entries.map(entry => ({ id: entry.id, name: entry.title }))
    : protectionKind === 'resource' ? resources.map(file => ({ id: file.id, name: file.path })) : definitions;
  const targetName = (target: Target) => entries.find(entry => entry.id === target.id)?.title ?? definitions.find(field => field.id === target.id)?.name ?? resources.find(file => file.id === target.id)?.path;
  const protectedTargets = view?.protections.filter(item => item.enabled && targetName(item.target)
    && (!item.target.objectId || entries.some(entry => entry.id === item.target.objectId))) ?? [];

  async function save(action: AgentAction) {
    setBusy(true); setError(''); setNotice('');
    try { return await act(action); } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <section className="reading-page live-panel collaboration-panel" aria-label="协作设置">
    <header className="reading-header"><h1>协作设置</h1></header>
    <CollaborationStatus />
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <ModelSettingsPanel active={active} ref={modelForm} changed={changed} />
    {view && <>
      <label>设置范围<select aria-label="协作设置范围" disabled={busy} value={scope} onChange={event => {
        if (!policyForm.current?.dirty() || window.confirm('放弃尚未保存的协作设置？')) setScope(event.target.value);
      }}><option value="">新会话默认设置</option>{view.sessions.map(session => <option key={session.id} value={session.id}>{session.name}</option>)}</select></label>
      {policy && <PolicyForm ref={policyForm} key={scope} busy={busy} policy={policy} save={async (input, expectedVersion) => {
        const updated = await save({ type: 'policy.update', ...(scope ? { sessionId: scope } : {}), policy: input, expectedVersion });
        if (!updated) return;
        setNotice('协作设置已保存。');
        return scope ? updated.sessions.find(session => session.id === scope)?.policy : updated.defaults;
      }} />}
      <form className="live-box" onSubmit={async event => {
        event.preventDefault();
        if (!name.trim() || policyForm.current?.dirty() && !window.confirm('放弃尚未保存的协作设置并新建会话？')) return;
        const id = sessionId.current ?? crypto.randomUUID();
        sessionId.current = id;
        if (await save({ type: 'session.create', id, name: name.trim() })) { sessionId.current = undefined; setName(''); setScope(id); }
      }}><label>新协作会话名称<input required value={name} maxLength={100} disabled={busy} onChange={event => { setName(event.target.value); sessionId.current = undefined; }} /></label><button disabled={busy || !name.trim()}>新建协作会话</button></form>
      {worldId && <section className="live-box">
        <h2>内容保护</h2><p>保护跨会话生效。AI 修改受保护内容需要本任务的明确授权。</p>
        <ReadStatus {...directory} /><ReadStatus {...root} />
        <form onSubmit={async event => {
          event.preventDefault();
          if (!targetId) return;
          const target: Target = { kind: protectionKind, id: targetId, ...(protectionKind === 'field' && objectId ? { objectId } : {}) };
          const previous = view.protections.find(item => item.target.kind === target.kind && item.target.id === target.id && item.target.objectId === target.objectId);
          if (await save({ type: 'protection.set', target, enabled: true, expectedVersion: previous?.version ?? 0 })) { setTargetId(''); setNotice('内容保护已保存。'); }
        }}>
          <label>保护范围<select disabled={busy} value={protectionKind} onChange={event => { setProtectionKind(event.target.value as Target['kind']); setTargetId(''); setObjectId(''); }}>
            <option value="object">条目或世界蓝图</option><option value="field">字段值</option><option value="definition">字段定义及其值</option><option value="resource">资料或正文文件</option>
          </select></label>
          <label>保护内容<select required disabled={busy} value={targetId} onChange={event => setTargetId(event.target.value)}><option value="">请选择</option>
            {options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
          {protectionKind === 'field' && <label>字段所在条目<select disabled={busy} value={objectId} onChange={event => setObjectId(event.target.value)}><option value="">所有采用此字段的条目</option>
            {entries.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label>}
          <button disabled={busy || !targetId}>保护所选内容</button>
        </form>
        <ul className="collaboration-protections">{protectedTargets.map(item => <li key={item.key}>
          <span>{targetName(item.target)}{item.target.objectId && ' · ' + targetName({ kind: 'object', id: item.target.objectId })}</span>
          <button disabled={busy} onClick={() => void save({ type: 'protection.set', target: item.target, enabled: false, expectedVersion: item.version })}>取消保护</button>
        </li>)}</ul>
      </section>}
    </>}
  </section>;
});

export function LiveTaskCard({ task, children }: { task: AgentTask; children?: React.ReactNode }) {
  const { act } = useLiveCollaboration();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function control(type: 'task.approve' | 'task.pause' | 'task.resume' | 'task.cancel') {
    setBusy(true); setError('');
    try { await act({ type, id: task.id, expectedVersion: task.version }); }
    catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <article className="collaboration-task live-box" id={task.id} data-task-id={task.id}>
    <h3>{task.title} · {statuses[task.status]}</h3>
    <p>{task.step}</p>
    {error && <p role="alert">{error}</p>}{task.error && <p role="alert">{task.error}</p>}
    {children}
    {task.conversation?.reply?.blueprint && <details className="wiki-document" open={task.needed.length > 0}>
      <summary>查看蓝图建议</summary><pre className="live-notes">{task.conversation.reply.blueprint}</pre>
    </details>}
    <CreationProposal task={task} />
    {task.needed.length > 0 && <ul>{task.needed.map(item => <li key={item.key}>{operationLabels[item.operation]}{item.target && ' · ' + item.target.id} · {item.reason}</li>)}</ul>}
    <div className="live-actions">
      {['waiting', 'blocked'].includes(task.status) && <button disabled={busy} onClick={() => void control('task.approve')}>仅授权本任务列出的操作</button>}
      {['running', 'queued', 'waiting', 'blocked'].includes(task.status) && <button disabled={busy} onClick={() => void control('task.pause')}>暂停任务</button>}
      {(['paused', 'interrupted'].includes(task.status) || task.status === 'failed' && task.retryable !== false) && <button disabled={busy} onClick={() => void control('task.resume')}>继续原任务</button>}
      {!['completed', 'cancelled'].includes(task.status) && <button disabled={busy} onClick={() => void control('task.cancel')}>取消后续执行</button>}
    </div>
  </article>;
}

export function LiveTasks({ worldId, selected }: { worldId?: string; selected?: string }) {
  const { view } = useLiveCollaboration();
  const { data: directory } = useWorkspaceRead(worldId ?? '', () => api.directory(worldId!));
  const tasks = view?.tasks.filter(task => !worldId || (task.conversation?.worldId ?? task.command?.worldId) === worldId) ?? [];
  const ordered = [...tasks].reverse().sort((a, b) => Number(b.id === selected) - Number(a.id === selected));
  return <section className="reading-page live-panel" aria-label="任务队列">
    <header className="reading-header"><h1>任务</h1></header>
    <CollaborationStatus />
    {view && ordered.length === 0 && <p>还没有任务。</p>}
    {ordered.map(task => <LiveTaskCard key={task.id} task={task}>
      {task.conversation?.reply && <p className="live-notes">{task.conversation.reply.message}</p>}
      {directory && task.command?.changes.filter(change => change.type === 'object.update').map(change => <p key={change.id}>拟修改 {directory.entries.find(entry => entry.id === change.id)?.title ?? change.id}</p>)}
    </LiveTaskCard>)}
  </section>;
}

export function BlueprintTaskProgress({ worldId }: { worldId?: string }) {
  const { view } = useLiveCollaboration();
  if (!worldId) return null;
  const tasks = view?.tasks.filter(item => item.conversation?.worldId === worldId) ?? [];
  const latest = tasks.at(-1);
  const applied = tasks.findLast(item => item.receipt && item.conversation?.reply?.structure?.entries.length)?.conversation?.reply?.structure;
  const proposals = tasks.filter(item => item.conversation?.mode === 'suggest' && item.status === 'completed' &&
    (item.conversation.reply?.blueprint || item.conversation.reply?.structure));
  if (!latest) return null;
  return <section className="reading-page live-panel" aria-label="蓝图协作进度" data-task-id={latest.id}>
    <h2>蓝图协作进度</h2>
    <p role="status">{statuses[latest.status]}。{latest.step}</p>
    <a href={pathFor(worldId, 'tasks', latest.id)}>查看蓝图协作任务</a>
    {applied && <div className="live-box"><h3>上次写入的条目与关系</h3><ProposedStructure structure={applied} applied /></div>}
    {proposals.length > 0 && <div className="live-box" aria-label="蓝图待确认建议">
      <p>确认创建只使用已保存的草案。这里的建议可以先编辑、采纳或稍后处理。</p>
      {proposals.map(proposal => <div key={proposal.id} className="live-box"><h3>{proposal.title}</h3><CreationProposal task={proposal} editable /></div>)}
    </div>}
  </section>;
}
