import { promptText, withPrompts, type PromptStore } from './prompts.ts';
import type { CreationPreviewRequest, CreationReply } from '../../contracts/creation-chat.ts';
import { CreationBatches } from './creation-batches.ts';
import { SpaceReading } from './space-reading.ts';
import { assertPreviewAccess, readMaterialBatch, readPreview } from './creation-preview.ts';
import { compare, comparison, proposalState } from './conflicts.ts';
import { taskOrigin } from './activity.ts';
import { AgentLog } from './agent-log.ts';
import { TaskUsage } from './agent-usage.ts';
import { assistant, user } from '@openai/agents-core';
import { EventEmitter } from 'node:events';
import { ZodError } from 'zod';
import type Database from 'better-sqlite3';
import { AppError } from '../core/errors.ts';
import { canonical, objectVersion } from '../core/model.ts';
import { agentActionSchema, delegatedReads, explicitReadTargets, hasActiveProtection, initialPolicy, missingPermissions, requirements, targetKey } from '../core/authorization.ts';
import { chatWorld } from '../../contracts/collaboration.ts';
import type { AgentAction, AgentTask, CollaborationView, Policy, Protection, Session, Target } from '../../contracts/collaboration.ts';
import { WorkspaceRepository } from './workspace.ts';
import { CreationModel } from './creation-model.ts';
import { askCreationModel, creationContext, creationTargets, validateDraft } from './creation-work.ts';
import { creationCommand, fieldReview } from './creation-structure.ts';
import { prepareReading, type ReadingCheckpoint } from './creation-reading.ts';
import { delegationDecision } from './delegation.ts';
import { resourceText, titleOf } from '../../client/wiki.ts';
import { executeWorldAgentTask } from './world-agent-task.ts';
import { WorldEvidenceReader } from './world-evidence.ts';
import type { WorldAgentWork } from '../../contracts/world-agent.ts';
import { prepareRevision } from './wiki-revision.ts';
import { prepareWikiEdit } from './wiki-agent.ts';
import { checkBasis, prepareCheckEdit } from './world-check.ts';
import { assertCreationBaseline } from './creation-baseline.ts';
import { assertUnclaimed, checkRework, prepareRework, reworkVersion, runRework } from './rework.ts';

const terminal = new Set(['completed', 'cancelled', 'conflict', 'failed']);
function fail(code: string, message: string, status = 409): never { throw new AppError(code, message, status); }
export class Collaboration {
  readonly log: AgentLog;
  readonly events = new EventEmitter();
  private active = new Map<string, Promise<void>>();
  private modelCalls = new Map<string, AbortController>();
  private closing = false;
  private readonly worldAgentEnabled = process.env.WORLDFORGE_WORLD_AGENT !== '0';
  private usedPrompts=new Map<string,Set<string>>();
  private inTask<T>(task:AgentTask,work:()=>T){
    if(!this.prompts || task.reviewOnly)return work();
    if(!task.promptVersion)throw new AppError('PROMPT_MISSING','旧任务缺少可验证的提示词版本，请本机审阅已有候选或重新发起。',503);
    const used=new Set(task.promptKeys);
    this.usedPrompts.set(task.id,used);
    return withPrompts(this.prompts.pinned(task.promptVersion),work,used);
  }
  constructor(private db: Database.Database, private workspace: WorkspaceRepository, private onPhase?: (id: string, phase: string) => Promise<void>, readonly model = new CreationModel(), private prompts?:PromptStore) {
    this.log = new AgentLog(new TaskUsage(db));
    db.transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS agent_meta(id INTEGER PRIMARY KEY CHECK(id=1), eventId INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS agent_proposal_parts(task TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS agent_reading_notes(taskId TEXT NOT NULL, sourceIndex INTEGER NOT NULL, offset INTEGER NOT NULL, notes TEXT NOT NULL, PRIMARY KEY(taskId,sourceIndex));
        CREATE TABLE IF NOT EXISTS agent_policies(id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS agent_sessions(id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS agent_protections(id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS agent_tasks(id TEXT PRIMARY KEY, data TEXT NOT NULL);
        INSERT OR IGNORE INTO agent_meta VALUES(1,0);`);
      const tasks = this.tasks();
      const latest = new Map(tasks.map(task => [task.sessionId, task.id]));
      const latestRevision = new Map(tasks.filter(t => t.wikiEdit).map(t => [t.wikiEdit!.proposalId,t.id]));
      for (const task of tasks) {
        if (task.wikiEdit && latestRevision.get(task.wikiEdit.proposalId) !== task.id && task.status === 'failed') continue;
        // Only revive the last affected read in a session. An older failure must not block newer work.
        if (task.status === 'failed' && task.retryable === false && task.error === '模型工具调用过多。' &&
            task.conversation?.phase && task.conversation.quotes.length && task.creationExecutor === 'agents-sdk-v1' &&
            latest.get(task.sessionId) === task.id && !task.command && !task.adoption && !task.receipt && !task.conversation.reply) {
          this.putTask(task.id, { status:'interrupted', retryable:true, error:undefined, step:'已支持分段读取，点击继续原任务重新核对资料' });
        } else if (['queued', 'running'].includes(task.status) || task.status === 'failed' && task.retryable !== false) {
          this.putTask(task.id, { status: 'interrupted', step: '进度已保存，点击继续后恢复原任务' });
        }
      }
    })();
  }
  private rows<T>(table: string): T[] { return (this.db.prepare(`SELECT data FROM ${table} ORDER BY rowid`).all() as { data: string }[]).map(r => JSON.parse(r.data)); }
  private save(table: string, id: string, value: unknown) { this.db.prepare(`INSERT INTO ${table} VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`).run(id, JSON.stringify(value)); }
  private changed() { this.db.prepare('UPDATE agent_meta SET eventId=eventId+1 WHERE id=1').run(); this.events.emit('change'); }
  batch(id: string, part: number) {
    return this.db.transaction(() => {
      const task = this.task(id);
      assertPreviewAccess(task,this.workspace.queries,this.rows<Protection>('agent_protections'));
      return readMaterialBatch(this.db,task,part);
    })();
  }
  creationPreview(input: CreationPreviewRequest) {
    return this.db.transaction(() => {
      const task = this.findTask(input.taskId);
      if (!task || task.sessionId !== input.sessionId || task.conversation?.worldId !== input.worldId)
        fail('NOT_FOUND','当前范围没有可预览的内容。',404);
      assertPreviewAccess(task,this.workspace.queries,this.rows<Protection>('agent_protections'));
      return readPreview(this.db,task,input);
    })();
  }
  private publishCreation(id:string, entries:number, relations:number, batchCount?:number) {
    const task = this.task(id);
    if (task.status !== 'running' || task.conversation?.reply) fail('TASK_HOLD','构思任务已停止。');
    const marker = task.creationPreview;
    // The batch writer owns the short transaction. Existing SSE publication runs after commit.
    this.save('agent_tasks',id,{...task, creationPreview:{
      sequence:(marker?.sequence ?? 0)+1, stage: batchCount === undefined ? 'proposal' : 'materials',
      entries, relations, batchCount:batchCount ?? marker?.batchCount ?? 0,
    }});
    this.changed();
  }
  tasks() { return this.rows<AgentTask>('agent_tasks'); }
  private findTask(id: string): AgentTask | undefined {
    const data = this.db.prepare('SELECT data FROM agent_tasks WHERE id=?').pluck().get(id) as string | undefined;
    return data === undefined ? undefined : JSON.parse(data);
  }
  task(id: string) {
    const task = this.findTask(id);
    if (!task) fail('NOT_FOUND', '未找到这个任务。', 404);
    return task;
  }
  private findSession(id: string): Session | undefined {
    const data = this.db.prepare('SELECT data FROM agent_sessions WHERE id=?').pluck().get(id) as string | undefined;
    return data === undefined ? undefined : JSON.parse(data);
  }
  private session(id: string) {
    const session = this.findSession(id);
    if (!session) fail('NOT_FOUND', '未找到这个会话。', 404);
    return session;
  }
  private putTask(id: string, patch: Partial<AgentTask>) {
    const task = this.task(id);
    const reply = patch.conversation?.reply;
    if (reply && task.conversation?.phase && !task.adoption && !task.rework) {
      patch.creationPreview = {
        sequence:(task.creationPreview?.sequence ?? 0)+1, stage:'final',
        entries:reply.structure?.entries.length ?? 0, relations:reply.structure?.relations.length ?? 0,
        batchCount:reply.batchCount ?? task.creationPreview?.batchCount ?? 0,
      };
    }
    const used=this.usedPrompts.get(id);
    if(used?.size)patch.promptKeys=[...used];
    const progressOnly = 'partialReply' in patch && Object.keys(patch).length === 1;
    this.save('agent_tasks', id, { ...task, ...patch, ...(patch.status && patch.status !== 'running' ? { partialReply: undefined } : {}),
      version: task.version + Number(!progressOnly), updatedAt: new Date().toISOString() }); this.changed();
  }
  private canReview(task: AgentTask) {
    if (!task.conversation?.phase || task.creationExecutor !== 'agents-sdk-v1' || task.conversation.reply ||
        task.receipt || task.command || task.adoption || task.retryable === false ||
        !['failed','paused','interrupted','cancelled'].includes(task.status)) return false;
    return Boolean(this.db.prepare("SELECT 1 FROM agent_proposal_parts WHERE task=? AND json_array_length(data,'$.reply.structure.entries')>0").get(task.id));
  }
  eventId() { return this.db.prepare('SELECT eventId FROM agent_meta WHERE id=1').pluck().get() as number; }
  read(): CollaborationView {
    return this.db.transaction(() => ({ eventId: this.eventId(),
      defaults: this.rows<Policy>('agent_policies')[0] ?? initialPolicy(), sessions: this.rows<Session>('agent_sessions'), protections: this.rows<Protection>('agent_protections'),
      tasks: this.tasks().map(task => task.checkEdit || task.wikiEdit ? { ...task, command: undefined } :
        this.canReview(task) ? { ...task, hasSavedProposal:true as const } : task.status === 'conflict' ? comparison(this.workspace, task, this.rows<Protection>('agent_protections')) : task), worldAgentEnabled: this.worldAgentEnabled }))();
  }
  private targetExists(target: Target) {
    const state = this.workspace.read();
    const found = target.kind === 'object' ? state.objects.some(o => o.id === target.id) : target.kind === 'resource' ? state.resources.some(r => r.id === target.id) : state.definitions.some(d => d.id === target.id);
    if (!found || target.objectId && !state.objects.some(o => o.id === target.objectId)) fail('MODEL_INVALID', '授权目标不存在。', 422);
  }
  action(input: unknown): CollaborationView {
    const action = agentActionSchema.parse(input) as AgentAction;
    this.db.transaction(() => {
      switch (action.type) {
        case 'policy.update': {
          const current = action.sessionId ? this.session(action.sessionId).policy : this.read().defaults;
          if (current.version !== action.expectedVersion) fail('VERSION_CONFLICT', '协作设置已有更新，请重新读取。');
          const policy = { ...action.policy, version: current.version + 1 };
          if (action.sessionId) {
            const session = this.session(action.sessionId);
            const permissionsChanged = !current.configured || canonical(current.permissions) !== canonical(policy.permissions);
            this.save('agent_sessions', action.sessionId, { ...session, policy, fullWorldGrants: permissionsChanged ? undefined : session.fullWorldGrants });
          }
          else this.save('agent_policies', 'default', policy); break;
        }
        case 'session.create': {
          const existing = this.findSession(action.id);
          if (existing) { if (existing.name !== action.name) fail('OPERATION_CONFLICT', '会话编号已用于其他会话。'); return; }
          const defaults = this.rows<Policy>('agent_policies')[0] ?? initialPolicy();
          this.save('agent_sessions', action.id, { id: action.id, name: action.name, policy: { ...defaults, version: 0 } }); break;
        }
        case 'session.clear-operation-grants': {
          const session = this.session(action.id);
          // Revoke only inherited grants. The original policy and explicit task decisions stay frozen.
          for (const task of this.tasks()) {
            if (task.sessionId!==session.id || chatWorld(task)!==action.worldId || task.receipt || task.status==='completed') continue;
            if (task.fullWorldGrant || task.operationGrants?.length) {
              this.putTask(task.id,{fullWorldGrant:false,operationGrants:[]});
            }
          }
          const operationGrants = { ...session.operationGrants };
          delete operationGrants[action.worldId];
          this.save('agent_sessions', session.id, { ...session, operationGrants, fullWorldGrants: session.fullWorldGrants?.filter(id => id !== action.worldId) });
          break;
        }
        case 'protection.set': {
          const key = targetKey(action.target), previous = this.read().protections.find(p => p.key === key);
          if ((previous?.version ?? 0) !== action.expectedVersion) fail('VERSION_CONFLICT', '内容保护已有更新，请重新读取。');
          if (action.enabled || !previous) this.targetExists(action.target);
          this.save('agent_protections', key, { key, target: action.target, enabled: action.enabled, version: action.expectedVersion + 1 }); break;
        }
        case 'task.enqueue': {
          if (action.intent === 'read' && action.command || action.intent === 'change' && !action.command) fail('MODEL_INVALID', '检查/读取任务不能携带修改，修改任务必须有明确命令。', 422);
          if (action.command?.changes.some(change => change.type === 'world.set-deleted')) fail('MODEL_INVALID', '删除或恢复世界必须由用户单独确认。', 422);
          this.session(action.sessionId); for (const target of action.reads) this.targetExists(target);
          const existing = this.findTask(action.id);
          if (existing) { const plan = (t: typeof action | AgentTask) => ({ id: t.id, sessionId: t.sessionId, title: t.title, intent: t.intent, reads: t.reads, command: 'originalCommand' in t ? t.originalCommand : t.command }); if (canonical(plan(existing)) !== canonical(plan(action))) fail('OPERATION_CONFLICT', '任务编号已用于另一份任务内容。'); return; }
          const now = new Date().toISOString();
          const { type: _type, ...plan } = action;
          this.save('agent_tasks', action.id, { ...plan, status: 'queued', step: '等待同会话前序任务', version: 1, grants: [], needed: [], createdAt: now, updatedAt: now }); break;
        }
        case 'task.resolve': {
          const task = this.task(action.id);
          if (task.adoption) assertUnclaimed(this.db, this.tasks().filter(t => t.id !== task.id), task.adoption.proposalId, task.adoption.batch);
          if (task.status !== 'conflict' || task.version !== action.expectedVersion || task.receipt ||
              this.workspace.history().some(h => h.taskId === task.id || h.operationId === task.command?.operationId))
            fail('TASK_STATE','任务已改变或已经写入，请重新读取。');
          const result = compare(this.workspace, task, this.rows<Protection>('agent_protections'), action.decisions);
          if (result.revision !== action.revision) fail('VERSION_CONFLICT','裁决期间资料已更新，请重新比较。');
          if (result.command) this.workspace.prepare(result.command, {actor:'agent',taskId:task.id});
          this.putTask(task.id, { originalCommand:task.originalCommand ?? task.command, command:result.command,
            resolution:[...task.resolution ?? [], ...result.resolution], status:result.command ? 'queued' : 'completed',
            error:undefined, retryable:undefined, grants:[], needed:[], operationGrants:[], fullWorldGrant:false,
            step:result.command ? '已裁决，重新核对修改权限' : '保留当前，无需写入' });
          break;
        }
        case 'task.compose': {
          const session = this.session(action.sessionId);
          const existing = this.findTask(action.id);
          if (existing) {
            const saved = existing.conversation;
            const { reply: _reply, modelIdentity: _model, ...request } = saved ?? {};
            if (!saved || existing.sessionId !== action.sessionId || existing.requestedFullWorldGrant !== action.authorizeWorld || canonical(request) !== canonical(action.request)) {
              fail('OPERATION_CONFLICT', '任务编号已用于另一份任务内容。');
            }
            return;
          }
          const provider = this.model.identify();
          if (provider.revision !== action.request.expectedModelRevision) fail('MODEL_CHANGED', '模型设置已有更新，请重新读取后再发送。');
          if (action.request.workbench && !this.worldAgentEnabled) fail('WORLD_AGENT_DISABLED', '全局助手试点入口暂不可用。', 503);
          if (action.request.workbench && (action.request.mode !== 'suggest' || action.request.phase || action.authorizeWorld) ||
            action.request.entryIds?.length && !action.request.workbench) fail('MODEL_INVALID', '工作台提议须先给用户审阅，引用条目只用于工作台提议。', 422);
          if (action.request.bodyEnabled !== undefined && action.request.phase !== 'foundation') fail('MODEL_INVALID','正文选项仅用于首次构思。',422);
          if (action.request.materials?.mode === 'complete' && (action.request.mode !== 'suggest' || action.request.phase !== 'foundation' || !action.request.quotes.length))
            fail('MODEL_INVALID','完整整理必须选择资料，并由用户逐批审阅。',422);
          if (!action.request.phase && (action.request.materials || action.request.quotes.length > 12)) fail('MODEL_INVALID','批量整理请从构思入口发起。',422);
          const plan = creationTargets(this.workspace.queries, action.request);
          if (action.authorizeWorld && action.request.mode !== 'apply') fail('MODEL_INVALID', '全部授权只用于按授权应用的构思任务。', 422);
          if (action.authorizeWorld && !session.fullWorldGrants?.includes(action.request.worldId)) {
            this.save('agent_sessions', session.id, { ...session, fullWorldGrants: [...session.fullWorldGrants ?? [], action.request.worldId] });
          }
          const now = new Date().toISOString();
          this.save('agent_tasks', action.id, {
            id: action.id, sessionId: action.sessionId, title: action.request.prompt.slice(0, 60) || '开始构思', intent: action.request.mode === 'apply' ? 'change' : 'read', ...plan,
            promptVersion:this.prompts?.pin(), effort: this.model.plan(action.request.phase === 'foundation' ? 'high' : 'medium'),
            conversation: { ...action.request, modelIdentity: provider.identity }, requestedFullWorldGrant: action.authorizeWorld,
            creationExecutor: 'agents-sdk-v1',
            status: 'queued', step: '等待同会话前序任务', version: 1, grants: [], needed: [], createdAt: now, updatedAt: now,
          } satisfies AgentTask);
          break;
        }
        case 'task.world-agent':
        case 'task.world-check': {
          this.enqueueWorldWork(action);
          break;
        }
        case 'task.decline-check': {
          const task = this.task(action.id);
          const work = task.worldAgent;
          if (task.status !== 'completed' || work?.executor !== 'agents-sdk-v1' || !work.reply?.check)
            fail('TASK_STATE', '当前任务没有可拒绝的检查提议。');
          if (work.checkDeclined) return;
          if (task.version !== action.expectedVersion) fail('VERSION_CONFLICT', '提议已变化，请重新读取。');
          if (this.hasCheck(task.id)) fail('TASK_STATE', '该提议已启动检查。');
          this.putTask(task.id, { worldAgent: { ...work, checkDeclined: true } });
          break;
        }
        case 'task.check-decision': {
          const task = this.task(action.id);
          if (task.version !== action.expectedVersion) fail('VERSION_CONFLICT', '检查结果已改变，请重新读取。');
          if (task.status !== 'completed' || task.worldAgent?.executor !== 'typescript-check-v1') fail('TASK_STATE', '只有已完成的检查可记录处理决定。');
          this.putTask(task.id, { worldAgent: { ...task.worldAgent, decision: action.decision } });
          break;
        }
        case 'task.wiki-revise':
        case 'task.wiki-apply': {
          const selectedItems = action.type === 'task.wiki-apply' ? action.selectedItems?.slice().sort() : undefined;
          const selectedIds = action.type === 'task.wiki-revise' ? [...action.selectedIds].sort() : undefined;
          const existing = this.findTask(action.id);
          if (existing) {
            if (existing.wikiEdit?.proposalId !== action.proposalId ||
                canonical(existing.wikiEdit?.selectedItems ?? null) !== canonical(selectedItems ?? null) || canonical(existing.wikiEdit?.selectedIds ?? null) !== canonical(selectedIds ?? null)) fail('OPERATION_CONFLICT', '任务编号已用于其他内容。');
            return;
          }
          const parent = this.task(action.proposalId);
          if (this.tasks().some(t => t.wikiEdit?.proposalId === parent.id && !['cancelled','failed','conflict'].includes(t.status)))
            fail('TASK_STATE', '这份候选已有采纳任务。');
          if (this.tasks().some(t => t.wikiEdit?.proposalId === parent.id &&
              this.workspace.history().some(record => record.taskId === t.id))) fail('TASK_STATE','原任务已有写入，请先核对回执。');
          const prepared = selectedIds ? prepareRevision(this.workspace, parent, action.id, selectedIds)
            : prepareWikiEdit(this.workspace, parent, action.id, selectedItems);
          const now = new Date().toISOString();
          this.save('agent_tasks', action.id, { id: action.id, sessionId: parent.sessionId, title: '采纳 Wiki 修改', intent: 'change',
            ...prepared, status: 'queued', step: '等待核对 Wiki 版本与权限', version: 1, grants: [], needed: [], createdAt: now, updatedAt: now } satisfies AgentTask);
          break;
        }
        case 'task.check-apply': {
          const existing = this.findTask(action.id);
          if (existing) {
            if (canonical(existing.checkEdit) !== canonical(action.edit)) fail('OPERATION_CONFLICT', '任务编号已用于另一份修改。');
            return;
          }
          const parent = this.task(action.edit.checkId);
          const {target,reads}=checkBasis(this.workspace,parent,action.edit);
          const command = prepareCheckEdit(this.workspace, target, action.edit.replacement, action.id);
          const now = new Date().toISOString();
          this.save('agent_tasks', action.id, { id: action.id, sessionId: parent.sessionId, title: '采纳检查中的资料修改', intent: 'change',
            checkEdit: action.edit, command, reads, status: 'queued',
            step: '等待核对当前资料版本与写入权限', version: 1, grants: [], needed: [], createdAt: now, updatedAt: now } satisfies AgentTask);
          break;
        }
        case 'task.rework': {
          const { id, request } = action;
          const tasks = this.tasks();
          const existing = tasks.find(item => item.id === id);
          if (existing) {
            if (canonical(existing.rework) !== canonical(request)) fail('OPERATION_CONFLICT', '任务编号已用于另一份返工内容。');
            return;
          }
          const proposal = this.task(request.proposalId);
          const source = checkRework(this.db, this.workspace.queries, tasks, request, proposal);
          const provider = this.model.identify();
          if (provider.identity !== source.modelIdentity) fail('MODEL_CHANGED', '请恢复原模型与服务后再返工。');
          prepareRework(this.db, request, proposal, request.versionId ? this.task(request.versionId) : undefined);
          const now = new Date().toISOString();
          this.save('agent_tasks', id, {
            id, sessionId: proposal.sessionId, title: '局部返工 · ' + request.feedback.slice(0, 60), intent: 'read',
            promptVersion:this.prompts?.pin(), reads: source.reads, rework: request, effort: this.model.plan('medium'),
            conversation: { worldId: source.worldId, prompt: request.feedback, mode: 'suggest', quotes: source.quotes,
              expectedModelRevision: provider.revision, modelIdentity: provider.identity },
            status: 'queued', step: '等待核对返工范围与授权', version: 1, grants: [], needed: [], createdAt: now, updatedAt: now,
          } satisfies AgentTask);
          break;
        }
        case 'task.adopt': {
          const { type: _type, id, ...adoption } = action;
          const existing = this.findTask(id);
          if (existing) {
            if (canonical(existing.adoption) !== canonical(adoption)) fail('OPERATION_CONFLICT', '任务编号已用于另一份任务内容。');
            return;
          }
          const proposal = this.task(adoption.proposalId);
          const conversation = proposal.conversation;
          if (adoption.versionId) {
            const version = reworkVersion(this.task(adoption.versionId), proposal, adoption.batch);
            if (canonical(version) !== canonical({ blueprint: adoption.blueprint, structure: adoption.structure }))
              fail('VERSION_CONFLICT', '内容与所选返工版本不一致，请重新核对。');
          }
          assertUnclaimed(this.db, this.tasks(), proposal.id, adoption.batch);
          if (proposal.status !== 'completed' || !conversation?.reply || (conversation.mode !== 'suggest' && (!conversation.reply.reviewNotes?.length || proposal.adoption || proposal.command || proposal.receipt)) ||
              (!conversation.reply.blueprint && !conversation.reply.structure)) {
            fail('TASK_STATE', '只能采纳已完成且尚未应用的蓝图建议。');
          }
          const state = this.workspace.read(false);
          let reads = proposal.reads;
          let quotes = conversation.quotes;
          const reply = { ...conversation.reply, blueprint: adoption.blueprint, structure: structuredClone(adoption.structure) };
          if (adoption.batch !== undefined && (!reply.batchCount || adoption.batch >= reply.batchCount || adoption.blueprint))
            fail('MODEL_INVALID','这批建议只可采纳条目和关系。',422);
          if (reply.batchCount) {
            const related = this.tasks().filter(t => t.adoption?.proposalId === proposal.id && !['cancelled','failed','conflict'].includes(t.status));
            if (related.some(t => t.adoption?.batch === adoption.batch || !t.receipt)) fail('TASK_STATE','此批已采纳，或前一批正在等待写入。');
            const revisions = new Set(related.map(t => t.receipt?.revision));
            if (reply.basedOnRevision === undefined || state.revision - reply.basedOnRevision !== revisions.size ||
              [...revisions].some(r => !r || r <= reply.basedOnRevision! || r > state.revision)) fail('VERSION_CONFLICT','草案已有其他修改，请重新核对。');
            reply.basedOnRevision = state.revision;
            delete reply.batchCount; delete reply.coverage; delete reply.candidateCount;
            const created = new Set(related.flatMap(t => t.command?.changes.flatMap(c => c.type === 'object.create' && c.kind === 'entry' ? [c.id] : []) ?? []));
            const merged = new Map(state.objects.filter(o => created.has(o.id)).map(o => [titleOf(state,o),o]));
            reads = [...reads];
            for (const entry of reply.structure?.entries ?? []) {
              const prior = merged.get(entry.title);
              if (!prior || entry.existingId) continue;
              const supplied = [...entry.fields ?? [], ...entry.concept ? [{name:'概念类型',value:entry.concept}] : []];
              const conflict = supplied.find(f => state.definitions.some(d => d.name === f.name && d.id in prior.fields && canonical(prior.fields[d.id]) !== canonical([f.value])));
              if (entry.body || conflict) fail('MODEL_INVALID','「' + entry.title + '」与已采纳同名条目的' + (entry.body ? '正文' : conflict!.name) + '需核对。请另取名称，或移除分歧内容后合并。',422);
              entry.existingId = prior.id;
              delete entry.body;
              delete entry.concept;
              entry.fields = entry.fields?.filter(f => !state.definitions.some(d => d.name === f.name && d.id in prior.fields));
              reads.push({ kind:'object', id:prior.id });
            }
            if (adoption.batch !== undefined) {
              const batch = this.batch(proposal.id,adoption.batch);
              const quote = conversation.quotes[batch.sourceIndex]!;
              quotes = [quote];
              reads = reads.filter(r => r.kind !== 'resource' || r.id === quote.resourceId);
              for (const item of [...reply.structure?.entries ?? [], ...reply.structure?.relations ?? []]) {
                if (!item.basis) continue;
                if (![...batch.structure.entries,...batch.structure.relations].some(source => canonical(source.basis) === canonical(item.basis)))
                  fail('MODEL_INVALID','依据与该批原文不符。',422);
                item.basis.sourceIndex = 0;
              }
              reply.message = batch.notes;
              delete reply.questions;
            }
          }
          if (conversation.workbench && reply.blueprint) fail('MODEL_INVALID', '工作台提议只采纳条目、字段或关系。', 422);
          // First materialize the exact proposal against its original state. The gate
          // then compares its actual changes before any approval or write.
          const start = proposalState(this.workspace, state, reply.basedOnRevision);
          const command = creationCommand(start, conversation.worldId, id, reply, reads);
          if (!command) fail('MODEL_OUTPUT', '请选择要保存的蓝图或条目。', 422);
          const now = new Date().toISOString();
          this.save('agent_tasks', id, {
            id, sessionId: proposal.sessionId, title: '应用蓝图与条目建议', intent: 'change', reads,
            conversation: { ...conversation, quotes, mode: 'apply', reply }, adoption, command, creationBaseline: proposal.creationBaseline,
            status: 'queued', step: '建议已确认，等待核对写入授权', version: 1, grants: [], needed: [], createdAt: now, updatedAt: now,
          } satisfies AgentTask);
          break;
        }
        default: {
          const task = this.task(action.id);
          if (task.version !== action.expectedVersion) fail('VERSION_CONFLICT', '任务状态已改变，请重新读取。');
          if (task.status === 'completed' || task.status === 'cancelled' &&
            !(action.type==='task.resume' && action.reviewOnly && this.canReview(task))) return;
          if (action.type==='task.exclude-source') {
            const work=task.worldAgent;
            if(work?.executor!=='agents-sdk-v1'||!work.review||!['paused','waiting','blocked','interrupted','failed'].includes(task.status))
              fail('TASK_STATE','暂停逐份核对后才能缩小范围。');
            const index=work.request.sources.findIndex(s=>s.resourceId===action.resourceId);
            const progress=work.review;
            if(index<0||progress.excluded.includes(index))fail('TASK_STATE','资料已不在当前范围。');
            this.putTask(task.id,{worldAgent:{...work,review:{...progress,excluded:[...progress.excluded,index],
              done:progress.done.filter(i=>i!==index),waiting:[]}},status:'paused',grants:[],needed:[],step:'已缩小范围，继续时重新核对授权'});
            break;
          }
          if (action.type === 'task.reject') {
            if (!['waiting', 'blocked', 'interrupted'].includes(task.status) || !task.needed.length) fail('TASK_STATE', '当前任务没有等待授权。');
            if(task.worldAgent?.executor==='agents-sdk-v1'&&task.worldAgent.review?.waiting.length){
              const progress=task.worldAgent.review;
              this.putTask(task.id,{worldAgent:{...task.worldAgent,review:{...progress,
                excluded:[...new Set([...progress.excluded,...progress.waiting])],waiting:[]}},
                needed:[],status:'queued',step:'仅交付已授权范围'});
              break;
            }
            if (task.worldAgent?.executor === 'typescript-check-v1') {
              const worldAgent = { ...task.worldAgent, findings: [...task.worldAgent.findings ?? [], {
                rule: 'permission-required' as const, message: '未授权的资料未纳入检查，其余结果已保留。',
              }] };
              this.putTask(task.id, { worldAgent, status: 'completed', needed: [], step: '已保留获准范围的检查结果' });
              break;
            }
            this.putTask(task.id, { status: 'cancelled', needed: [], step: '你没有授权。这项任务已结束，可以继续讨论。' });
            break;
          }
          if (action.type === 'task.allow-operation') {
            const worldId = task.conversation?.worldId ?? task.worldAgent?.request.worldId ?? (task.wikiEdit || task.checkEdit ? task.command?.worldId : undefined);
            const cited = task.needed.filter(item => item.operation === action.operation);
            const protections = this.read().protections;
            if (!worldId || !['waiting', 'blocked'].includes(task.status) || task.policy?.permissions[action.operation] === 'deny' ||
                !cited.some(item => item.sessionEligible) || cited.some(item => hasActiveProtection(item, protections))) {
              fail('TASK_STATE', '这项操作只能按原任务逐项授权。');
            }
            const session = this.session(task.sessionId);
            const existing = session.operationGrants?.[worldId] ?? [];
            const operationGrants = { ...session.operationGrants, [worldId]: [...new Set([...existing, action.operation])] };
            this.save('agent_sessions', session.id, { ...session, operationGrants });
            this.putTask(task.id, { operationGrants: [...new Set([...(task.operationGrants ?? []), action.operation])],
              needed: [], status: 'queued', step: '已记住本世界对话中的同类授权' });
            break;
          }
          if (action.type === 'task.cancel') { this.putTask(task.id, { status: 'cancelled', step: '任务已取消，已有成果未回滚' }); this.modelCalls.get(task.id)?.abort(); break; }
          if (action.type === 'task.pause') {
            if (!['running', 'queued', 'waiting', 'blocked', 'paused', 'interrupted'].includes(task.status)) fail('TASK_STATE', '失败或冲突任务不能通过暂停改变恢复条件。');
            this.putTask(task.id, { status: 'paused', step: '用户已暂停，已保存成果保留' });
            this.modelCalls.get(task.id)?.abort();
          }
          if (action.type === 'task.resume') {
            this.checkRevisionOwner(task);
            if (!(task.status==='cancelled' && action.reviewOnly) && !['paused', 'interrupted'].includes(task.status) && !(task.status === 'failed' && task.retryable !== false)) fail('TASK_STATE', '只有暂停、中断或可重试失败任务可以继续；等待授权的任务须先明确授权，冲突或无效方案须重新准备。');
            if (action.useDefaultEffort && (!task.effort?.rejected || action.reviewOnly)) fail('TASK_STATE', '当前任务无需调整推理强度。');
            if (task.effort?.rejected && !action.useDefaultEffort && !action.reviewOnly) fail('TASK_STATE', '请确认按服务默认重试此步。');
            if(task.worldAgent?.executor==='agents-sdk-v1'&&task.worldAgent.review){
              const review=task.worldAgent.review;
              const limit=action.budget??review.limit;
              if(limit<=review.used && review.done.length+review.excluded.length<task.worldAgent.request.sources.length)
                fail('TASK_STATE','累计额度已用完，请明确提高总上限或缩小范围。');
              this.putTask(task.id,{worldAgent:{...task.worldAgent,review:{...review,limit}}});
            }
            if (action.reviewOnly) {
              if (action.budget !== undefined || !this.canReview(task)) fail('TASK_STATE','请仅对有已保存条目的可恢复任务发起本机审阅，且不指定调用预算。');
            } else if (task.conversation?.materials) {
              const prior=this.db.prepare('SELECT used,allowance FROM space_budget WHERE task=?').get(task.id) as {used:number;allowance:number}|undefined;
              const limit=action.budget??prior?.allowance??task.conversation.materials.budget;
              if(prior&&limit<=prior.used)fail('TASK_STATE','累计已使用 '+prior.used+' 次。请提高累计上限或仅在本机审阅。');
              this.db.prepare('INSERT INTO space_budget VALUES (?,0,?) ON CONFLICT(task) DO UPDATE SET allowance=excluded.allowance').run(task.id,limit);
            }
            this.putTask(task.id, { status: 'queued', reviewOnly: action.reviewOnly,
              ...(action.useDefaultEffort && task.effort ? { effort: { ...task.effort, rejected: undefined, useDefault: true } } : {}), step: action.reviewOnly ? '正在本机核对已有候选' : '用户已请求继续原任务', error: undefined, retryable: undefined });
          }
          if (action.type === 'task.approve') {
            if (!['waiting', 'blocked', 'interrupted'].includes(task.status) || !task.needed.length) fail('TASK_STATE', '当前任务没有等待这项授权。');
            this.putTask(task.id, { grants: [...new Set([...task.grants, ...task.needed.map(r => r.key)])], needed: [], status: 'queued', step: '仅授权本任务的已列明范围' });
          }
        }
      }
      this.changed();
    })();
    void this.pump(); return this.read();
  }
  private hasCheck(proposalId: string) {
    return this.tasks().some(task => task.worldAgent?.executor === 'typescript-check-v1' && task.worldAgent.request.proposalId === proposalId);
  }
  private enqueueWorldWork(action: Extract<AgentAction, { type: 'task.world-agent' | 'task.world-check' }>) {
    this.session(action.sessionId);
    const executor = action.type === 'task.world-agent' ? 'agents-sdk-v1' : 'typescript-check-v1';
    const existing = this.findTask(action.id);
    if (existing) {
      if (existing.sessionId !== action.sessionId || existing.worldAgent?.executor !== executor || canonical(existing.worldAgent.request) !== canonical(action.request)) fail('OPERATION_CONFLICT', '任务编号已用于另一份任务内容。');
      return;
    }
    if (!this.worldAgentEnabled) fail('WORLD_AGENT_DISABLED', '全局助手试点入口暂不可用。', 503);
    const { worldId, sources, expectedModelRevision } = action.request;
    this.workspace.queries.assertEditableWorld(worldId);
    if (new Set(sources.map(item => item.resourceId)).size !== sources.length) fail('MODEL_INVALID', '同一份资料只能选择一个对照版本。', 422);
    const provider = this.model.identify();
    if (provider.revision !== expectedModelRevision) fail('MODEL_CHANGED', '模型设置已有更新，请重新读取后再发送。');
    let work: WorldAgentWork, title: string;
    if (action.type === 'task.world-agent') {
      const reader = new WorldEvidenceReader(this.workspace, worldId);
      const limit=action.request.reviewLimit;
      for (const source of sources) {
        const resource=reader.current(source);
        if(limit && !resource.space) fail('MODEL_INVALID','逐份核对只接受当前空间文件。',422);
      }
      for (const entry of action.request.objects) {
        const object = this.workspace.queries.ownedObject(worldId,entry.id);
        if (!object) fail('NOT_FOUND', '当前世界没有此引用条目。', 404);
        if (objectVersion(object) !== entry.version) fail('VERSION_CONFLICT', '引用条目已变更，请重新加入引用。');
      }
      title = action.request.prompt.slice(0, 60);
      work = { executor: 'agents-sdk-v1', modelIdentity: provider.identity, request: action.request,
        ...(limit?{review:{limit,used:0,done:[],waiting:[],excluded:[]}}:{}) };
    } else {
      const { proposalId, question } = action.request;
      if (proposalId) {
        const proposal = this.task(proposalId);
        const from = proposal.worldAgent?.executor === 'agents-sdk-v1' ? proposal.worldAgent : undefined;
        if (!from || proposal.status !== 'completed' || proposal.sessionId !== action.sessionId || from.request.worldId !== worldId ||
          canonical(from.reply?.check) !== canonical({ question, sources })) fail('MODEL_INVALID', '检查范围与原提议不一致。', 422);
        if (from.checkDeclined) fail('TASK_STATE', '该检查提议已拒绝。');
        if (this.hasCheck(proposalId)) return;
      }
      title = question.slice(0, 60);
      work = { executor: 'typescript-check-v1', modelIdentity: provider.identity, request: action.request };
    }
    const now = new Date().toISOString();
    this.save('agent_tasks', action.id, { id: action.id, sessionId: action.sessionId, title, intent: 'read', reads: [],
      promptVersion:this.prompts?.pin(), effort: this.model.plan(action.type === 'task.world-check' || sources.length > 1 ? 'high'
        : sources.length || action.request.objects.length ? 'low' : undefined),
      worldAgent: work, status: 'queued', step: '等待同会话前序任务', version: 1, grants: [], needed: [], createdAt: now, updatedAt: now } satisfies AgentTask);
  }
  private checkRevisionOwner(task: AgentTask) {
    const edit = task.wikiEdit;
    if (!edit) return;
    const attempts = this.tasks().filter(t => t.wikiEdit?.proposalId === edit.proposalId);
    if (attempts.at(-1)?.id !== task.id || attempts.some(t => t.id !== task.id && (t.receipt || !terminal.has(t.status))))
      fail('TASK_STATE', '已有新的采纳任务，不能继续旧选择。');
  }
  private gate(id: string) {
    let task = this.task(id);
    if (this.closing || task.status !== 'running') return { state: 'stopped' } as const;
    const before = this.workspace.read(false);
    let reuse:string|undefined;
    if (task.checkEdit) {
      const parent=this.task(task.checkEdit.checkId);
      const basis=checkBasis(this.workspace,parent,task.checkEdit);
      if(parent.sessionId!==task.sessionId || basis.reads.some(r=>!task.reads.some(t=>t.kind===r.kind && t.id===r.id)))
        fail('VERSION_CONFLICT','检查所需的读取范围已变化，请重新检查。');
      if(task.command && task.command.baseRevision!==before.revision){
        const fresh=prepareCheckEdit(this.workspace,basis.target,task.checkEdit.replacement,task.id);
        if(canonical(fresh)!==canonical({...task.command,baseRevision:before.revision}))
          fail('VERSION_CONFLICT','检查目标已有变化，请重新检查。');
        this.putTask(id,{command:fresh});
        task=this.task(id);
      }
    }
    if (task.wikiEdit) this.checkRevisionOwner(task);
    if (task.wikiEdit && !task.wikiEdit.selectedIds) {
      const parent = this.task(task.wikiEdit.proposalId);
      if (parent.worldAgent?.executor === 'agents-sdk-v1' && parent.worldAgent.reply?.edit) {
        const {input}=parent.worldAgent.reply.edit;
        if(input.action==='space') reuse=input.targetId??undefined;
        const fresh = prepareWikiEdit(this.workspace,parent,task.id,task.wikiEdit.selectedItems);
        if (parent.sessionId !== task.sessionId || canonical(fresh) !== canonical({command:task.command,reads:task.reads,wikiEdit:task.wikiEdit}))
          fail('OPERATION_CONFLICT','原委托与选择已有变化。');
      }
    }
    if (task.wikiEdit?.selectedIds) {
      const parent = this.task(task.wikiEdit.proposalId);
      const fresh = prepareRevision(this.workspace, parent, task.id, task.wikiEdit.selectedIds);
      if (parent.sessionId !== task.sessionId || canonical(fresh) !== canonical({command:task.command, reads:task.reads, wikiEdit:task.wikiEdit}))
        fail('OPERATION_CONFLICT', '已保存的选择与原提案不一致。');
    }
    if (task.command && task.command.baseRevision !== before.revision) {
      if (this.workspace.history().some(h=>h.operationId===task.command!.operationId)) fail('OPERATION_CONFLICT','请先核对原操作。');
      const result = compare(this.workspace,task,this.rows<Protection>('agent_protections'));
      if (result.fields.length) fail('VERSION_CONFLICT','同一字段有新修改，请比较后决定。');
      this.putTask(id, { command:result.command, originalCommand:task.originalCommand ?? task.command,
        resolution:[...task.resolution ?? [], ...result.resolution],
        ...(!result.command ? {status:'completed' as const, step:'当前内容已一致，无需写入',needed:[]} : {}) });
      if (!result.command) return {state:'stopped'} as const;
      task = this.task(id);
    }
    const prepared = task.command ? this.workspace.prepare(task.command, { actor: 'agent', taskId: id, ...taskOrigin(task, before) },reuse) : undefined;
    const after = prepared && 'state' in prepared ? prepared.state : before;
    const worldId = task.conversation?.worldId ?? (task.wikiEdit || task.checkEdit ? task.command?.worldId : undefined);
    const recheckOwners = worldId ? task.reads.flatMap(target =>
      target.kind === 'resource' ? this.workspace.queries.resourceReferenceOwners(worldId, target.id).map(id => ({ kind: 'object' as const, id })) : []) : [];
    const reads=worldId ? [...task.reads,...recheckOwners] : explicitReadTargets(task.reads,before);
    const all = requirements({ ...task, reads }, prepared && 'state' in prepared ? prepared.changes : [], before, after);
    const resources = new Map([...before.resources,...after.resources].map(r => [r.id,r]));
    const localResources = new Set([...before.resources,...after.resources].filter(r => r.worldId === worldId).map(r => r.id));
    const inConversationWorld = (target?: Target) => {
      if (!worldId) return false;
      if (!target) return true;
      const { id, kind, objectId } = target;
      if (kind === 'object' || objectId) return [...after.objects, ...before.objects].some(row => row.id === (objectId ?? id) && row.worldId === worldId);
      if (kind === 'resource') return localResources.has(id);
      return [...after.definitions, ...before.definitions].some(row => row.id === id && row.scope === worldId);
    };
    const missing = missingPermissions(task, all, this.rows<Protection>('agent_protections'), item => inConversationWorld(item.target) && Boolean(
      task.fullWorldGrant || task.policy?.permissions[item.operation] !== 'deny' && task.operationGrants?.includes(item.operation)
    ), before);
    const protectedOperations = new Set(missing.filter(item => item.protection).map(item => item.operation));
    const needed = missing.map(item => {
      const target = item.target;
      const sessionEligible = !protectedOperations.has(item.operation) && task.policy?.permissions[item.operation] !== 'deny' && inConversationWorld(target);
      if (!target || protectedOperations.has(item.operation)) return { ...item, sessionEligible };
      const { id, kind } = target;
      const object = after.objects.find(row => row.id === id) ?? before.objects.find(row => row.id === id);
      const label = kind === 'object' ? object && titleOf(after, object)
        : kind === 'resource' ? resources.get(id)?.path
          : (after.definitions.find(row => row.id === id) ?? before.definitions.find(row => row.id === id))?.name;
      return { ...item, label, sessionEligible };
    });
    if (!needed.length) return { state: 'ready', prepared } as const;
    this.putTask(id, { status: needed.some(r => task.policy?.permissions[r.operation] === 'deny' && !r.protection) ? 'blocked' : 'waiting', needed, step: '尚未应用，等待用户决定授权范围' });
    return { state: 'waiting' } as const;
  }
  private async compose(task: AgentTask) {
    const request = task.conversation!;

    const indexed = Boolean(request.materials || request.phase && request.quotes.length || request.quotes.some(q => {
      const saved = this.workspace.queries.resourceVersion(q.worldId,q.resourceId,q.version);
      return saved.chunked || saved.mime.includes('wordprocessingml') || saved.mime === 'application/pdf';
    }));
    let context = creationContext(this.workspace.queries, task, request, indexed);
    const currentQuotes = new Set(request.quotes.map(quote => canonical(quote)));
    const readKeys = new Set(task.reads.map(targetKey));
    const previous = this.tasks().filter(job => job.id !== task.id && !job.adoption && !job.rework && job.sessionId === task.sessionId && job.status === 'completed' &&
      job.conversation?.worldId === request.worldId && job.conversation.modelIdentity === request.modelIdentity &&
      job.conversation.quotes.every(quote => currentQuotes.has(canonical(quote))) && job.reads.every(target => readKeys.has(targetKey(target)))).slice(-4).flatMap(job => {
      const { prompt, reply } = job.conversation!;
      const summary = JSON.stringify({ message: reply!.message.slice(0, 2000), questions: reply!.questions,
        proposed: reply!.structure?.entries.map(entry => ({ key: entry.key, title: entry.title, concept: entry.concept, fields: entry.fields })),
        relations: reply!.structure?.relations.map(({ title, source, target }) => ({ title, source, target })),
        open: reply!.structure?.openQuestions }).slice(0, 12000);
      return prompt ? [user(prompt), assistant(summary)] : [assistant(summary)];
    });
    const controller = new AbortController();
    this.modelCalls.set(task.id, controller);
    this.putTask(task.id, { step: task.reviewOnly ? '正在本机核对候选和原文' : '已核对读取授权，正在向配置的模型请求回复' });
    let previewTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const checkAccess = () => {
        controller.signal.throwIfAborted();
        const gate = this.gate(task.id);
        if (gate.state !== 'ready') fail(gate.state === 'waiting' ? 'PERMISSION_REQUIRED' : 'TASK_HOLD', '任务已停止，等待用户决定。', 403);
      };
      const checkBaseline = () => assertCreationBaseline(task, this.workspace.queries.entry(request.worldId, request.worldId,true));
      let displayed = '', pendingPreview = '';
      const publishPreview = () => {
        previewTimer = undefined;
        if (pendingPreview === displayed) return;
        checkAccess();
        this.putTask(task.id, { partialReply: pendingPreview || undefined });
        displayed = pendingPreview;
      };
      const showPreview = (text: string) => {
        pendingPreview = Array.from(text.replace(/\s+/gu, ' ').trim()).slice(-180).join('');
        if (!pendingPreview || !displayed) {
          clearTimeout(previewTimer);
          publishPreview();
        } else if (pendingPreview !== displayed && !previewTimer) {
          previewTimer = setTimeout(() => {
            try { publishPreview(); }
            catch (error) { controller.abort(error); }
          }, 120);
        }
      };
      const reading = indexed ? new SpaceReading(this.db,this.workspace,task.id,request,controller.signal,
        () => { checkAccess(); checkBaseline(); },step => this.putTask(task.id,{ step })) : undefined;
      const batches = request.phase ? new CreationBatches(this.db,task.id,step=>this.putTask(task.id,{step}),
        request.phase==='foundation' ? request.bodyEnabled : undefined,
        (entries,relations) => this.publishCreation(task.id,entries,relations)) : undefined;
      if (task.reviewOnly || batches?.repairSpent) {
        if (!batches) fail('TASK_STATE','当前任务没有构思批次。');
        await reading?.prepareIndex();
        checkAccess();
        reading?.check();
        context = creationContext(this.workspace.queries, task, request, indexed);
        const candidate = batches.review(reply => validateDraft(reply, request, context.content, reading, true));
        const coverage = request.materials?.mode === 'complete' ? this.db.prepare(`
          SELECT count(*) AS batchCount, sum(json_extract(data,'$.end') - json_extract(data,'$.start')) AS coverage,
            sum(json_array_length(data,'$.structure.entries')) AS candidateCount FROM space_batches WHERE task=? HAVING count(*)>0
        `).get(task.id) as Pick<CreationReply,'batchCount'|'coverage'|'candidateCount'> | undefined : undefined;
        const reply = { ...candidate, ...coverage, basedOnRevision:context.revision };
        this.putTask(task.id, { conversation:{...request, reply}, partialReply:undefined, reviewOnly:undefined, step:'已保存待核实候选' });
        this.db.prepare('DELETE FROM agent_proposal_parts WHERE task=?').run(task.id);
        return;
      }
      const adapter = this.model.adapter(request.modelIdentity, task.effort);
      const extraction = this.model.adapter(request.modelIdentity, task.effort, 'read');
      await reading?.prepare(extraction,(count,entries,relations) => this.publishCreation(task.id,entries,relations,count));
      const reply = { ...await askCreationModel(adapter, task, request, async () => {
        // The model may spend time deciding to read, so check protections again before sending bytes.
        checkAccess();
        context = creationContext(this.workspace.queries, task, request,indexed);
        reading?.check();
        const overview = reading?.overview(context.content) ?? context.content;
        if (!request.phase) return overview;
        const legacy = reading?.legacySelections();
        if (reading && !legacy) return overview;
        return prepareReading(legacy ? {...overview,quotes:legacy} : context.content, extraction, controller.signal, request.prompt || promptText('creation.foundation','opening'), {
          load: index => this.db.prepare('SELECT offset, notes FROM agent_reading_notes WHERE taskId=? AND sourceIndex=?').get(task.id, index) as ReadingCheckpoint | undefined,
          save: (index, checkpoint, step) => this.db.transaction(() => {
            this.db.prepare('INSERT OR REPLACE INTO agent_reading_notes VALUES (?,?,?,?)').run(task.id, index, checkpoint.offset, checkpoint.notes);
            this.putTask(task.id, { step });
          })(),
        }, reading?.check ?? (() => { checkAccess(); checkBaseline(); }), reading?.charge);
      }, previous, controller.signal, () => context.content, reading?.check ?? (batches ? ()=>{checkAccess(); checkBaseline();} : checkAccess), showPreview, reading, batches,
        skill => this.putTask(task.id, { creationSkills: [skill] })), basedOnRevision: context.revision,
        ...(reading?.result ? { batchCount:reading.result.count, coverage:reading.result.total, candidateCount:reading.result.candidates } : {}) };
      if (reading) reading.check(); else checkAccess();
      // A verified excerpt establishes provenance, not the accuracy of a paraphrase.
      if (request.phase==='foundation' && request.bodyEnabled && task.policy?.contribution==='organize') {
        for (const entry of reply.structure?.entries ?? []) {
          if (entry.existingId || !entry.body) continue;
          if (entry.basis?.kind!=='candidate' && entry.basis?.excerpt?.includes(entry.body.trim())) continue;
          (reply.reviewNotes ??= []).push('「'+entry.title+'」正文含改写或推测，请对照原文核实后采纳。');
        }
      }
      let command: AgentTask['command'];
      try {
        this.workspace.queries.assertEditableWorld(request.worldId);
        checkBaseline();
        if (reply.structure) {
          const warnings=fieldReview(this.workspace.read(false),request.worldId,reply,task.reads);
          if (warnings.length) (reply.reviewNotes??=[]).push(...warnings.slice(0,Math.max(0,540-(reply.reviewNotes?.length??0))));
        }
        if (!reply.reviewNotes?.length && request.mode === 'apply' && reply.blueprint && !context.canEdit) throw new AppError('MODEL_SOURCE_FORMAT', '当前蓝图必须保留原件，可以改用仅建议。', 422);
        if (!reply.reviewNotes?.length && request.mode === 'apply' && (reply.blueprint || reply.structure)) command = creationCommand(this.workspace.read(false), request.worldId, task.id, reply, task.reads);
      } catch (error) {
        if (error instanceof AppError && error.status < 500) {
          this.putTask(task.id, { conversation: { ...request, reply }, status: error.code === 'VERSION_CONFLICT' ? 'conflict' : 'failed',
            retryable: false, step: '建议尚未应用，请核对资料并重新准备', error: error.message });
        }
        throw error;
      }
      this.putTask(task.id, { conversation: { ...request, reply }, partialReply: undefined, command, step: command ? '蓝图建议已准备，核对写入授权' : '回复已保存' });
      if (batches) this.db.prepare('DELETE FROM agent_proposal_parts WHERE task=?').run(task.id);
    } catch (error) {
      if (controller.signal.reason instanceof AppError) throw controller.signal.reason;
      if (error instanceof AppError && error.code === 'MODEL_TIMEOUT') {
        throw new AppError(error.code, `${error.message}材料已保留，可以继续原任务。`, error.status);
      }
      throw error;
    } finally {
      clearTimeout(previewTimer);
      this.modelCalls.delete(task.id);
    }
  }
  // Keep the read task immutable after delivery. Its execution is a separate
  // command, inserted before the completion event can expose a clickable proposal.
  private finishWorldTurn(id: string, patch: Partial<AgentTask>) {
    const work = patch.worldAgent;
    if (patch.needed?.some(item => item.operation === 'read' && item.protection)) this.log.redactTask(id);
    if (patch.status !== 'completed' || work?.executor !== 'agents-sdk-v1' ||
        !work.request.delivery || !work.reply || !(work.reply.wiki || work.reply.wikiRevision || work.reply.edit)) {
      this.putTask(id, patch);
      return;
    }
    this.db.transaction(() => {
      const current = this.task(id);
      if (current.status !== 'running') return;
      const parent = { ...current, ...patch };
      const state = this.workspace.read(false);
      const decision = delegationDecision(parent, state, (world, resource, version) =>
        resourceText({ ...state, resourceVersions: [this.workspace.queries.resourceVersion(world, resource, version)] }, resource, version));
      if (decision.kind !== 'execute' || work.request.delivery !== 'delegate') {
        const reply = decision.kind === 'read'
          ? { ...work.reply!, wiki: undefined, edit:undefined, wikiRevision: undefined, wikiReads: undefined, message: decision.reason }
          : work.reply;
        this.putTask(id, { ...patch, worldAgent: { ...work, reply, delegation: decision }, step: decision.reason });
        return;
      }
      const executionId = crypto.randomUUID();
      const selected = work.reply!.wikiRevision?.changes.map(c => c.id).sort();
      let prepared;
      try {
        prepared = selected ? prepareRevision(this.workspace, parent, executionId, selected)
          : prepareWikiEdit(this.workspace, parent, executionId);
      } catch (error) {
        if (!(error instanceof AppError) || error.status >= 500) throw error;
        this.putTask(id, { ...patch, worldAgent: { ...work, delegation: { kind:'preview', reason:error.message } }, step:error.message });
        return;
      }
      const now = new Date().toISOString();
      const grants = delegatedReads(parent.grants,work.request.worldId,prepared.reads,state);
      this.save('agent_tasks', executionId, {
        id:executionId, sessionId:parent.sessionId, title:'执行 Wiki 委托', intent:'change',
        ...prepared, policy:parent.policy, operationGrants:parent.operationGrants, fullWorldGrant:parent.fullWorldGrant,
        status:'queued', step:'核对委托范围、版本与授权', version:1, grants, needed:[], createdAt:now, updatedAt:now,
      } satisfies AgentTask);
      this.putTask(id, { ...patch, worldAgent: { ...work, reply:{ ...work.reply!, message:decision.reason },
        delegation: { ...decision, executionId } }, step:'已交执行任务，结果见执行回执' });
    })();
  }

  private async pump() {
    if (this.closing) return;
    const sessions = this.rows<Session>('agent_sessions').filter(session => !this.active.has(session.id));
    if (!sessions.length) return;
    // One rowid-ordered pass per synchronous scheduling round. Never cache across rounds.
    const queues = new Map(sessions.map(session => [session.id, [] as AgentTask[]]));
    for (const task of this.tasks()) queues.get(task.sessionId)?.push(task);
    for (const session of sessions) {
      // A delegated child occupies its parent's queue position, even on restart.
      const queue = queues.get(session.id)!;
      const pending = new Map(queue.filter(t => !terminal.has(t.status)).map(t => [t.id,t]));
      const task = queue.map(t => pending.get(t.id) ?? (t.worldAgent?.executor === 'agents-sdk-v1'
        ? pending.get(t.worldAgent.delegation?.executionId ?? '') : undefined)).find(Boolean);
      if (!task || task.status !== 'queued') continue;
      const worldId = task.conversation?.worldId ?? task.worldAgent?.request.worldId ?? (task.wikiEdit || task.checkEdit ? task.command?.worldId : undefined);
      const scoped = task.policy ? task.operationGrants ?? [] : worldId ? session.operationGrants?.[worldId] ?? [] : [];
      const full = task.policy ? task.fullWorldGrant : worldId ? session.fullWorldGrants?.includes(worldId) : undefined;
      this.putTask(task.id, { policy: task.policy ?? session.policy, operationGrants: scoped, fullWorldGrant: full, status: 'running', step: task.policy ? '继续原任务与原授权' : '开始并保存当前会话授权' });
      const run = Promise.resolve().then(() => this.log.scope(task.id, this.model.read(), () => this.run(task.id))).finally(() => { this.active.delete(session.id); if (!this.closing) void this.pump(); });
      this.active.set(session.id, run);
    }
  }
  private async run(id: string) {
    try {
      const task = this.task(id);
      if (this.closing || task.status !== 'running') return;
      if (task.worldAgent) {
        const controller = new AbortController();
        this.modelCalls.set(id, controller);
        try {
          const work = task.worldAgent;
          const previous = this.tasks().filter(item => item.id !== id && item.sessionId === task.sessionId && item.status === 'completed').flatMap(item => {
            const turn = item.worldAgent;
            return turn?.executor === 'agents-sdk-v1' && turn.request.worldId === work.request.worldId && turn.modelIdentity === work.modelIdentity &&
              !turn.review && !turn.request.sources.length && !turn.request.objects.length && turn.reply && !turn.reply.historyHits && !turn.reply.graphIds && !turn.reply.matches && !turn.reply.edit && !turn.reply.wiki && !turn.reply.wikiRevision && !turn.reply.wikiReads && !turn.reply.coverage && !turn.reply.evidence.length
              ? [{ user: turn.request.prompt, assistant: turn.reply.message.slice(0, 1600) }] : [];
          }).slice(-4);
          await this.inTask(task,()=>executeWorldAgentTask(task.worldAgent!, this.model, this.workspace, () => this.task(id),
            () => this.rows<Protection>('agent_protections'), patch => this.finishWorldTurn(id, patch), controller.signal, previous,{
              load:index=>this.db.prepare('SELECT offset, notes FROM agent_reading_notes WHERE taskId=? AND sourceIndex=?').get(id,index) as ReadingCheckpoint|undefined,
              save:(index,checkpoint)=>{this.db.prepare('INSERT OR REPLACE INTO agent_reading_notes VALUES (?,?,?,?)').run(id,index,checkpoint.offset,checkpoint.notes);},
            }));
        } finally { this.modelCalls.delete(id); }
        return;
      }
      const prior = this.workspace.taskReceipt(id,task.command?.operationId);
      if (prior) { this.putTask(id, { status: 'completed', step: '核对已提交成果，未重复写入', needed: [], receipt:prior }); return; }
      if (task.result && !task.command) {
        this.putTask(id, { status: 'completed', step: '读取任务已完成', needed: [] });
        return;
      }
      await this.onPhase?.(id, 'started');
      if (this.gate(id).state !== 'ready') return;
      await this.onPhase?.(id, 'beforeApply');
      let gate = this.gate(id);
      if (gate.state !== 'ready') return;
      if (task.rework && !task.reworkResult) {
        const request = task.rework;
        const controller = new AbortController();
        this.modelCalls.set(id, controller);
        try {
          const proposal = this.task(request.proposalId);
          const guard = () => {
            controller.signal.throwIfAborted();
            if (this.gate(id).state !== 'ready') fail('TASK_HOLD', '返工已停止，等待核对授权。');
            checkRework(this.db, this.workspace.queries, this.tasks(), request, proposal);
          };
          const plan = prepareRework(this.db, request, proposal, request.versionId ? this.task(request.versionId) : undefined);
          this.putTask(id, { step: '正在返工所选内容，未写入正式资料' });
          const result = await this.inTask(task,()=>runRework(this.model.adapter(task.conversation!.modelIdentity, task.effort), plan, controller.signal, guard));
          guard();
          this.putTask(id, { reworkResult: result, conversation: { ...task.conversation!, reply: {
            message: '已生成返工版本，请在原建议中对照后选择。' } }, status: 'completed', step: '返工候选已保存，等待审阅' });
          return;
        } finally { this.modelCalls.delete(id); }
      }
      if (task.conversation && !task.conversation.reply) {
        await this.inTask(task,()=>this.compose(this.task(id)));
        gate = this.gate(id);
        if (gate.state !== 'ready') return;
      }
      // The final authorization and synchronous write share the same turn.
      if (gate.prepared) {
        const receipt = this.workspace.commit(gate.prepared);
        this.putTask(id, { receipt, status: 'completed', step: '任务已完成，正式修改已保存', needed: [] });
      } else if (task.conversation) {
        this.putTask(id, { status: 'completed', step: '已保存 AI 回复', needed: [] });
      } else {
        const result = this.authorizedRead(id);
        this.putTask(id, { result, status: 'completed', step: '读取任务已完成', needed: [] });
      }
    } catch (e) {
      const task = this.task(id);
      if (task.status !== 'running') return;
      const committed = this.workspace.taskReceipt(id,task.command?.operationId);
      if (committed) { this.putTask(id, { status: 'interrupted', step: '保存结果待核对，点击继续原任务', error: '正式修改可能已经生效，继续时只核对原操作。' }); return; }
      if (e instanceof AppError && e.code === 'MATERIAL_BUDGET') {
        this.putTask(id,{ status:'paused',step:e.message, error:e.message });
        return;
      }
      if (e instanceof AppError && e.code === 'MODEL_EFFORT_UNSUPPORTED' && task.effort) {
        const identity = task.conversation?.modelIdentity ?? task.worldAgent?.modelIdentity;
        if (identity) this.model.rejectEffort(identity);
        this.putTask(id, { status: 'failed', retryable: true, effort: { ...task.effort, rejected: true },
          step: '等待确认重试', error: '服务拒绝了推理参数。按服务默认重试此步可能产生新的费用。' });
        return;
      }
      const conflict = e instanceof AppError && e.code === 'VERSION_CONFLICT';
      const retryable = task.conversation?.materials?.mode === 'complete' && e instanceof AppError && ['MODEL_OUTPUT','MODEL_OUTPUT_LIMIT'].includes(e.code) || !(e instanceof ZodError) && !(e instanceof AppError && e.status < 500);
      this.putTask(id, { status: this.closing ? 'interrupted' : conflict ? 'conflict' : 'failed', retryable: !conflict && retryable,
        step: this.closing ? '进度已保存，点击继续' : conflict || !retryable ? '尚未应用，请核对资料并重新准备方案' : '执行遇到故障，排除原因后可继续原任务', error: e instanceof Error ? e.message : '执行失败' });
    } finally { this.usedPrompts.delete(id); }
  }
  /** The future model tool receives only these explicit targets, never a complete workspace snapshot. */
  authorizedRead(id: string) {
    const task = this.task(id);
    if (task.status === 'completed') return task.result ?? [];
    const state = this.workspace.read();
    const all=requirements({...task,command:undefined,reads:explicitReadTargets(task.reads,state)},[],state,state);
    if (task.status !== 'running' || !task.policy || missingPermissions(task,all,this.rows<Protection>('agent_protections'),undefined,state).length) fail('PERMISSION_REQUIRED', '尚未授权本任务的读取范围。', 403);
    return task.reads.map(target => { this.targetExists(target); return { target, value: target.kind === 'object' ? state.objects.find(o => o.id === target.id) : target.kind === 'field' ? (target.objectId ? state.objects.find(o => o.id === target.objectId)?.fields[target.id] : state.objects.filter(o => target.id in o.fields).map(o => ({ id: o.id, values: o.fields[target.id] }))) : target.kind === 'definition' ? state.definitions.find(d => d.id === target.id) : state.resourceVersions.find(v => v.id === target.id && v.version === state.resources.find(r => r.id === target.id)?.version) }; });
  }
  async stop() { this.closing = true; for (const call of this.modelCalls.values()) call.abort(); await Promise.allSettled(this.active.values()); for (const task of this.tasks()) if (['queued', 'running'].includes(task.status)) this.putTask(task.id, { status: 'interrupted', step: '进度已保存，点击继续原任务' }); }
}
