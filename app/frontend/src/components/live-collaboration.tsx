import {useLanguage} from '../language.tsx';
import { forwardRef, useId, useRef, useState } from 'react';
import type { AgentAction, AgentTask, Target } from '../../../contracts/collaboration.ts';
import type { CreationRequest } from '../../../contracts/creation-chat.ts';
import { PolicyForm } from './policy-form.tsx';
import { useDirtyGuard, type DirtyHandle } from '../hooks/useDirtyGuard.ts';
import { api } from '../api.ts';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { errorText, useWorkspaceRead } from '../workspace-data.ts';
import { ReadStatus } from './live-workspace.tsx';
import { PromptSettings, TaskPrompts } from './prompt-settings.tsx';
import { ModelSettingsPanel } from './live-model-settings.tsx';
import { TaskPermission } from './task-permission.tsx';
import { TaskPolicy } from './wiki-delivery.tsx';
import { pathFor, settingSections, type SettingSection } from '../world.ts';
import { TaskRecovery } from './recovery.tsx';
import { ConflictPanel } from './conflict-panel.tsx';
import { CreationProposal } from './creation-proposal.tsx';
import { SettingsSelect } from './settings-select.tsx';
import { LiveSettingsFrame as SettingsPage } from './module-view.tsx';
import { Page, TaskRecord } from './workspace-pages.tsx';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';
import { Label } from './ui/label.tsx';

export const statuses: Record<AgentTask['status'], string> = {
  queued: '排队中', running: '执行中', waiting: '等待授权', blocked: '权限禁止',
  paused: '已暂停', interrupted: '等待继续', conflict: '资料有冲突',
  failed: '执行失败', completed: '已完成', cancelled: '已取消',
};

export function CollaborationStatus() {
  const { view, connection, error, retry } = useLiveCollaboration();
  return <ReadStatus loading={!view && connection === 'opening'} error={error || (connection === 'offline' ? '协作连接暂时中断。' : undefined)} retry={retry} />;
}

export const LiveCollaborationSettings = forwardRef<DirtyHandle, {
  section: SettingSection; worldId?: string; revision: number; active: boolean; changed(): void;
  creationMode: CreationRequest['mode']; setCreationMode(mode: CreationRequest['mode']): void;
}>(function LiveCollaborationSettings({ section, worldId, revision, active, changed, creationMode, setCreationMode }, ref) {
  const { view, act } = useLiveCollaboration();
  const nameId = useId();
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
  const protectionWorld = section === 'protection' ? worldId ?? '' : '';
  const directory = useWorkspaceRead(protectionWorld, () => api.directory(protectionWorld), active, revision);
  const root = useWorkspaceRead(protectionWorld, () => api.entry(protectionWorld, protectionWorld), active, revision);
  const policy = scope ? view?.sessions.find(session => session.id === scope)?.policy : view?.defaults;
  const entries = directory.data?.entries ?? [];
  const definitions = (root.data?.definitions ?? []).filter(definition => !definition.system);
  const files = useWorkspaceRead(protectionWorld, () => api.files(protectionWorld), active, revision);
  const resources = Array.from(new Map([...(root.data?.resources ?? []), ...(files.data?.files ?? [])]
    .filter(resource => resource.worldId === worldId).map(file => [file.id, file])).values());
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
  const {locale,change,t,failed}=useLanguage();
  const title = section==='language'?t('language'):settingSections.find(([key]) => key === section)?.[1] ?? '设置';
  return <SettingsPage title={title}>
    {section==='language'&&<section className="settings-section">
      <SettingsSelect label={t('language')} value={locale} onChange={v=>change(v==='en'?'en':'zh-CN')}
        options={[{value:'zh-CN',label:'简体中文'},{value:'en',label:'English'}]}/>
      <p className="settings-help">{t('preference')}</p>{failed&&<p role="alert">{t('preferenceFailed')}</p>}
    </section>}
    {section === 'prompts' && <PromptSettings active={active} ref={modelForm}/>}
    {section === 'model' && <ModelSettingsPanel active={active} ref={modelForm} changed={changed} />}
    {(section === 'collaboration' || section === 'protection') && <CollaborationStatus />}
    {section === 'creation' && <section className="settings-section">
      <SettingsSelect label="蓝图应用方式" value={creationMode}
        options={[{ value: 'suggest', label: '仅生成建议' }, { value: 'apply', label: '按授权应用建议' }]}
        onChange={value => setCreationMode(value === 'apply' ? 'apply' : 'suggest')} />
      <p className="settings-help">创建世界时默认聚焦此选项。每次开始构思仍由你确认，授权以本次选择为准。</p>
    </section>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {view && section === 'collaboration' && <>
      <SettingsSelect label="设置范围" accessibleLabel="协作设置范围" disabled={busy} value={scope}
        onChange={value => { if (!policyForm.current?.dirty() || window.confirm('放弃尚未保存的协作设置？')) setScope(value); }}
        options={[{ value: '', label: '新会话默认设置' }, ...view.sessions.map(session => ({ value: session.id, label: session.name }))]} />
      {policy && <PolicyForm workbench ref={policyForm} key={scope} busy={busy} policy={policy} save={async (input, expectedVersion) => {
        const updated = await save({ type: 'policy.update', ...(scope ? { sessionId: scope } : {}), policy: input, expectedVersion });
        if (!updated) return;
        setNotice('协作设置已保存。');
        return scope ? updated.sessions.find(session => session.id === scope)?.policy : updated.defaults;
      }} />}
      <form className="settings-section" onSubmit={async event => {
        event.preventDefault();
        if (!name.trim() || policyForm.current?.dirty() && !window.confirm('放弃尚未保存的协作设置并新建会话？')) return;
        const id = sessionId.current ?? crypto.randomUUID();
        sessionId.current = id;
        if (await save({ type: 'session.create', id, name: name.trim() })) { sessionId.current = undefined; setName(''); setScope(id); }
      }}><div className="preference-row"><Label htmlFor={nameId}>新协作会话名称</Label><Input className="settings-control" id={nameId} required value={name} maxLength={100} disabled={busy} onChange={event => { setName(event.target.value); sessionId.current = undefined; }} /></div>
        <div className="settings-actions"><Button size="sm" variant="outline" disabled={busy || !name.trim()}>新建协作会话</Button></div></form>
    </>}
    {section === 'protection' && (!worldId ? <p className="reading-description">选择一个世界后，可以设置它的内容保护。</p> : view && <section>
        <p className="reading-description">保护跨会话生效。AI 修改受保护内容需要本任务的明确授权。</p>
        <ReadStatus {...directory} /><ReadStatus {...root} /><ReadStatus {...files} />
        <form onSubmit={async event => {
          event.preventDefault();
          if (!targetId) return;
          const target: Target = { kind: protectionKind, id: targetId, ...(protectionKind === 'field' && objectId ? { objectId } : {}) };
          const previous = view.protections.find(item => item.target.kind === target.kind && item.target.id === target.id && item.target.objectId === target.objectId);
          if (await save({ type: 'protection.set', target, enabled: true, expectedVersion: previous?.version ?? 0 })) { setTargetId(''); setNotice('内容保护已保存。'); }
        }}>
          <SettingsSelect label="保护范围" disabled={busy} value={protectionKind} onChange={next => { setProtectionKind(next as Target['kind']); setTargetId(''); setObjectId(''); }}
            options={[{ value: 'object', label: '条目或世界蓝图' }, { value: 'field', label: '字段值' }, { value: 'definition', label: '字段定义及其值' }, { value: 'resource', label: '资料或正文文件' }]} />
          <SettingsSelect label="保护内容" disabled={busy} value={targetId} onChange={setTargetId}
            options={[{ value: '', label: '请选择' }, ...options.map(option => ({ value: option.id, label: option.name }))]} />
          {protectionKind === 'field' && <SettingsSelect label="字段所在条目" disabled={busy} value={objectId} onChange={setObjectId}
            options={[{ value: '', label: '所有采用此字段的条目' }, ...entries.map(entry => ({ value: entry.id, label: entry.title }))]} />}
          <div className="settings-actions"><Button size="sm" disabled={busy || !targetId}>保护所选内容</Button></div>
        </form>
        <ul>{protectedTargets.map(item => <li className="preference-row" key={item.key}>
          <span>{targetName(item.target)}{item.target.objectId && ' · ' + targetName({ kind: 'object', id: item.target.objectId })}</span>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void save({ type: 'protection.set', target: item.target, enabled: false, expectedVersion: item.version })}>取消保护</Button>
        </li>)}</ul>
      </section>)}
  </SettingsPage>;
});

export function LiveTaskCard({ task, children }: { task: AgentTask; children?: React.ReactNode }) {
  const { act } = useLiveCollaboration();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function control(type: 'task.approve' | 'task.pause' | 'task.resume' | 'task.cancel') {
    setBusy(true); setError('');
    try { await act({ type, id: task.id, expectedVersion: task.version,
      ...(type === 'task.resume' && task.effort?.rejected ? { useDefaultEffort: true } : {}) }); }
    catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <article className="task-record" id={task.id} data-task-id={task.id}>
    <TaskRecord title={task.title} status={statuses[task.status]} step={task.step}>
    {error && <p role="alert">{error}</p>}{task.error && <p role="alert">{task.error}</p>}
    {children}
    {task.conversation?.reply?.blueprint && <details className="wiki-document" open={task.needed.length > 0}>
      <summary>查看蓝图建议</summary><pre className="live-notes">{task.conversation.reply.blueprint}</pre>
    </details>}
    <CreationProposal task={task} />
    {(task.wikiEdit || task.worldAgent) && <TaskPolicy task={task} />}
    {task.promptVersion && <TaskPrompts id={task.id}/>}
    <TaskPermission task={task} />
    {task.status === 'conflict' && <ConflictPanel task={task} />}
    <TaskRecovery task={task} />
    <div className="live-actions">
      {['running', 'queued'].includes(task.status) && <Button size="sm" variant="outline" disabled={busy} onClick={() => void control('task.pause')}>暂停任务</Button>}
      {task.conversation?.materials && ['paused','interrupted','failed'].includes(task.status) && <span>继续沿用已消耗的次数，可在 AI 协作中调整累计上限。</span>}
      {(['paused', 'interrupted'].includes(task.status) || task.status === 'failed' && task.retryable !== false) && <Button size="sm" disabled={busy} onClick={() => void control('task.resume')}>{task.effort?.rejected ? '按服务默认重试此步' : '继续原任务'}</Button>}
      {!['completed', 'cancelled', 'waiting', 'blocked'].includes(task.status) && <Button size="sm" variant="outline" disabled={busy} onClick={() => void control('task.cancel')}>取消后续执行</Button>}
    </div>
    </TaskRecord>
  </article>;
}

export function LiveTasks({ worldId, selected }: { worldId?: string; selected?: string }) {
  const { view } = useLiveCollaboration();
  const { data: directory } = useWorkspaceRead(worldId ?? '', () => api.directory(worldId!));
  const tasks = view?.tasks.filter(task => !worldId || (task.conversation?.worldId ?? task.worldAgent?.request.worldId ?? task.wikiEdit?.worldId ?? task.command?.worldId ?? task.originalCommand?.worldId ??
    view.tasks.find(item => item.id === task.checkEdit?.checkId)?.worldAgent?.request.worldId) === worldId) ?? [];
  const ordered = [...tasks].reverse().sort((a, b) => Number(b.id === selected) - Number(a.id === selected));
  return <Page title="任务">
    <CollaborationStatus />
    {view && ordered.length === 0 && <p className="panel-empty">暂无任务。</p>}
    {ordered.map(task => <LiveTaskCard key={task.id} task={task}>
      {worldId && task.wikiEdit && <a className="source-link" href={pathFor(worldId, 'tasks', task.wikiEdit.proposalId)}>查看原委托</a>}
      {worldId && task.worldAgent?.executor === 'agents-sdk-v1' && <>
        <p className="live-notes">{task.worldAgent.request.prompt}</p>
        {task.worldAgent.delegation?.executionId &&
          <a className="source-link" href={pathFor(worldId, 'tasks', task.worldAgent.delegation.executionId)}>查看执行任务</a>}
      </>}
      {task.conversation?.reply && <p className="live-notes">{task.conversation.reply.message}</p>}
      {directory && task.command?.changes.filter(change => change.type === 'object.update').map(change => <p key={change.id}>拟修改 {directory.entries.find(entry => entry.id === change.id)?.title ?? change.id}</p>)}
    </LiveTaskCard>)}
  </Page>;
}

export function DraftSuggestions({ worldId, onAdopt }: { worldId: string; onAdopt?(): void }) {
  const { view } = useLiveCollaboration();
  const tasks = view?.tasks.filter(item => item.conversation?.worldId === worldId) ?? [];
  const proposals = tasks.filter(item => !item.adoption && item.conversation && (item.conversation.mode === 'suggest' ||
    item.conversation.reply?.reviewNotes?.length) && item.status === 'completed' &&
    (item.conversation.reply?.blueprint || item.conversation.reply?.structure));
  if (!proposals.length) return null;
  return <section className="draft-progress" aria-label="AI 建议">
    <h2>AI 建议</h2>
    {proposals.map(proposal => <div key={proposal.id} className="live-box"><CreationProposal task={proposal} editable onAdopt={onAdopt} /></div>)}
  </section>;
}
