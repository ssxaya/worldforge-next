import { Annotation, Command, END, START, StateGraph, interrupt } from '@langchain/langgraph';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { EventEmitter } from 'node:events';
import { ZodError } from 'zod';
import type Database from 'better-sqlite3';
import { AppError } from '../core/errors.ts';
import { canonical } from '../core/model.ts';
import { agentActionSchema, hasActiveProtection, initialPolicy, missingPermissions, requirements, targetKey } from '../core/authorization.ts';
import type { AgentAction, AgentTask, CollaborationView, Policy, Protection, Session, Target } from '../../contracts/collaboration.ts';
import { WorkspaceRepository } from './workspace.ts';
import { CreationModel } from './creation-model.ts';
import { askCreationModel, creationContext, creationTargets } from './creation-work.ts';
import { creationCommand } from './creation-structure.ts';
import { prepareReading, type ReadingCheckpoint } from './creation-reading.ts';
import type { ModelRequest } from '../../contracts/demo.ts';
import { titleOf } from '../../client/wiki.ts';

const GraphState = Annotation.Root({ id: Annotation<string>() });
const terminal = new Set(['completed', 'cancelled', 'conflict', 'failed']);
function fail(code: string, message: string, status = 409): never { throw new AppError(code, message, status); }
export class Collaboration {
  readonly events = new EventEmitter();
  private graph;
  private active = new Map<string, Promise<void>>();
  private modelCalls = new Map<string, AbortController>();
  private closing = false;
  constructor(private db: Database.Database, private workspace: WorkspaceRepository, private onPhase?: (id: string, phase: string) => Promise<void>, readonly model = new CreationModel()) {
    db.transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS agent_meta(id INTEGER PRIMARY KEY CHECK(id=1), eventId INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS agent_reading_notes(taskId TEXT NOT NULL, sourceIndex INTEGER NOT NULL, offset INTEGER NOT NULL, notes TEXT NOT NULL, PRIMARY KEY(taskId,sourceIndex));
        CREATE TABLE IF NOT EXISTS agent_policies(id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS agent_sessions(id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS agent_protections(id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS agent_tasks(id TEXT PRIMARY KEY, data TEXT NOT NULL);
        INSERT OR IGNORE INTO agent_meta VALUES(1,0);`);
      for (const task of this.tasks()) if ((!terminal.has(task.status) || task.status === 'failed' && task.retryable !== false) && task.status !== 'paused') this.putTask(task.id, { status: 'interrupted', step: '进度已保存，点击继续后恢复原任务' });
    })();
    this.graph = new StateGraph(GraphState)
      .addNode('start', async ({ id }) => {
        const task = this.task(id);
        if (!task.policy) this.putTask(id, { policy: this.session(task.sessionId).policy });
        this.putTask(id, { step: '核对原任务范围与适用授权' }); await this.onPhase?.(id, 'started'); return {};
      })
      .addNode('authorize', ({ id }) => { this.gate(id); return {}; })
      .addNode('apply', async ({ id }) => {
        await this.onPhase?.(id, 'beforeApply');
        let task = this.task(id);
        const prior = this.workspace.history().find(h => h.operationId === task.command?.operationId);
        if (prior?.actor === 'agent' && prior.taskId === id) { this.putTask(id, { receipt: { operationId: prior.operationId, revision: prior.revision } }); return {}; }
        this.gate(id);
        if (task.conversation && !task.conversation.reply) {
          await this.compose(task);
          task = this.task(id);
          this.gate(id);
        }
        if (task.command) {
          // No awaits between the final gate and synchronous atomic commit.
          const receipt = this.workspace.commit(this.workspace.prepare(task.command, { actor: 'agent', taskId: id }));
          this.putTask(id, { receipt, step: '正式修改已整体保存' });
        } else if (!task.conversation) this.putTask(id, { step: '读取范围已获授权', result: this.authorizedRead(id) });
        return {};
      }).addEdge(START, 'start').addEdge('start', 'authorize').addEdge('authorize', 'apply').addEdge('apply', END)
      .compile({ checkpointer: new SqliteSaver(db) });
  }
  private rows<T>(table: string): T[] { return (this.db.prepare(`SELECT data FROM ${table} ORDER BY rowid`).all() as { data: string }[]).map(r => JSON.parse(r.data)); }
  private save(table: string, id: string, value: unknown) { this.db.prepare(`INSERT INTO ${table} VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`).run(id, JSON.stringify(value)); }
  private changed() { this.db.prepare('UPDATE agent_meta SET eventId=eventId+1 WHERE id=1').run(); this.events.emit('change'); }
  tasks() { return this.rows<AgentTask>('agent_tasks'); }
  task(id: string) { const task = this.tasks().find(t => t.id === id); if (!task) fail('NOT_FOUND', '未找到这个任务。', 404); return task; }
  private session(id: string) { const session = this.rows<Session>('agent_sessions').find(s => s.id === id); if (!session) fail('NOT_FOUND', '未找到这个会话。', 404); return session; }
  private putTask(id: string, patch: Partial<AgentTask>) { const task = this.task(id); this.save('agent_tasks', id, { ...task, ...patch, version: task.version + 1, updatedAt: new Date().toISOString() }); this.changed(); }
  read(): CollaborationView {
    return this.db.transaction(() => ({ eventId: (this.db.prepare('SELECT eventId FROM agent_meta WHERE id=1').get() as { eventId: number }).eventId,
      defaults: this.rows<Policy>('agent_policies')[0] ?? initialPolicy(), sessions: this.rows<Session>('agent_sessions'), protections: this.rows<Protection>('agent_protections'), tasks: this.tasks() }))();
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
          const existing = this.read().sessions.find(s => s.id === action.id);
          if (existing) { if (existing.name !== action.name) fail('OPERATION_CONFLICT', '会话编号已用于其他会话。'); return; }
          this.save('agent_sessions', action.id, { id: action.id, name: action.name, policy: { ...this.read().defaults, version: 0 } }); break;
        }
        case 'session.clear-operation-grants': {
          const session = this.session(action.id);
          if (!session.operationGrants?.[action.worldId] && !session.fullWorldGrants?.includes(action.worldId)) return;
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
          const existing = this.tasks().find(t => t.id === action.id);
          if (existing) { const plan = (t: typeof action | AgentTask) => ({ id: t.id, sessionId: t.sessionId, title: t.title, intent: t.intent, reads: t.reads, command: t.command }); if (canonical(plan(existing)) !== canonical(plan(action))) fail('OPERATION_CONFLICT', '任务编号已用于另一份任务内容。'); return; }
          const now = new Date().toISOString();
          const { type: _type, ...plan } = action;
          this.save('agent_tasks', action.id, { ...plan, status: 'queued', step: '等待同会话前序任务', version: 1, grants: [], needed: [], createdAt: now, updatedAt: now }); break;
        }
        case 'task.compose': {
          const session = this.session(action.sessionId);
          const existing = this.tasks().find(task => task.id === action.id);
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
          const reads = creationTargets(this.workspace.queries, action.request);
          if (action.authorizeWorld && action.request.mode !== 'apply') fail('MODEL_INVALID', '全部授权只用于按授权应用的构思任务。', 422);
          if (action.authorizeWorld && !session.fullWorldGrants?.includes(action.request.worldId)) {
            this.save('agent_sessions', session.id, { ...session, fullWorldGrants: [...session.fullWorldGrants ?? [], action.request.worldId] });
          }
          const now = new Date().toISOString();
          this.save('agent_tasks', action.id, {
            id: action.id, sessionId: action.sessionId, title: action.request.prompt.slice(0, 60), intent: action.request.mode === 'apply' ? 'change' : 'read', reads,
            conversation: { ...action.request, modelIdentity: provider.identity }, requestedFullWorldGrant: action.authorizeWorld,
            status: 'queued', step: '等待同会话前序任务', version: 1, grants: [], needed: [], createdAt: now, updatedAt: now,
          } satisfies AgentTask);
          break;
        }
        case 'task.adopt': {
          const { type: _type, id, ...adoption } = action;
          const existing = this.tasks().find(task => task.id === id);
          if (existing) {
            if (canonical(existing.adoption) !== canonical(adoption)) fail('OPERATION_CONFLICT', '任务编号已用于另一份任务内容。');
            return;
          }
          const proposal = this.task(adoption.proposalId);
          const conversation = proposal.conversation;
          if (proposal.status !== 'completed' || !conversation?.reply || conversation.mode !== 'suggest' ||
              (!conversation.reply.blueprint && !conversation.reply.structure)) {
            fail('TASK_STATE', '只能采纳已完成且尚未应用的蓝图建议。');
          }
          const reply = { ...conversation.reply, blueprint: adoption.blueprint, structure: adoption.structure };
          const command = creationCommand(this.workspace.read(false), conversation.worldId, id, reply, proposal.reads);
          if (!command) fail('MODEL_OUTPUT', '请选择要保存的蓝图或条目。', 422);
          const now = new Date().toISOString();
          this.save('agent_tasks', id, {
            id, sessionId: proposal.sessionId, title: '应用蓝图与条目建议', intent: 'change', reads: proposal.reads,
            conversation: { ...conversation, mode: 'apply', reply }, adoption, command,
            status: 'queued', step: '建议已确认，等待核对写入授权', version: 1, grants: [], needed: [], createdAt: now, updatedAt: now,
          } satisfies AgentTask);
          break;
        }
        default: {
          const task = this.task(action.id);
          if (task.version !== action.expectedVersion) fail('VERSION_CONFLICT', '任务状态已改变，请重新读取。');
          if (['completed', 'cancelled'].includes(task.status)) return;
          if (action.type === 'task.reject') {
            if (!['waiting', 'blocked'].includes(task.status)) fail('TASK_STATE', '当前任务没有等待授权。');
            this.putTask(task.id, { status: 'cancelled', needed: [], step: '你没有授权。这项任务已结束，可以继续讨论。' });
            break;
          }
          if (action.type === 'task.allow-operation') {
            const worldId = task.conversation?.worldId;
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
            if (!['paused', 'interrupted'].includes(task.status) && !(task.status === 'failed' && task.retryable !== false)) fail('TASK_STATE', '只有暂停、中断或可重试失败任务可以继续；等待授权的任务须先明确授权，冲突或无效方案须重新准备。');
            this.putTask(task.id, { status: 'queued', step: '用户已请求继续原任务', error: undefined, retryable: undefined });
          }
          if (action.type === 'task.approve') {
            if (!['waiting', 'blocked'].includes(task.status) || !task.needed.length) fail('TASK_STATE', '当前任务没有等待这项授权。');
            this.putTask(task.id, { grants: [...new Set([...task.grants, ...task.needed.map(r => r.key)])], needed: [], status: 'queued', step: '仅授权本任务的已列明范围' });
          }
        }
      }
      this.changed();
    })();
    void this.pump(); return this.read();
  }
  private gate(id: string) {
    const check = () => {
      const task = this.task(id), before = this.workspace.read(false);
      const prepared = task.command ? this.workspace.prepare(task.command, { actor: 'agent', taskId: id }) : undefined;
      const after = prepared && 'state' in prepared ? prepared.state : before;
      const all = requirements(task, prepared && 'state' in prepared ? prepared.changes : [], before, after);
      const worldId = task.conversation?.worldId;
      const inConversationWorld = (target?: Target) => {
        if (!worldId) return false;
        if (!target) return true;
        const { id, kind, objectId } = target;
        if (kind === 'object' || objectId) return [...after.objects, ...before.objects].some(row => row.id === (objectId ?? id) && row.worldId === worldId);
        if (kind === 'resource') return [...after.resources, ...before.resources].some(row => row.id === id && row.worldId === worldId);
        return [...after.definitions, ...before.definitions].some(row => row.id === id && row.scope === worldId);
      };
      const missing = missingPermissions(task, all, this.read().protections, item => inConversationWorld(item.target) && Boolean(
        task.fullWorldGrant || task.policy?.permissions[item.operation] !== 'deny' && task.operationGrants?.includes(item.operation)
      ), task.fullWorldGrant ? before : undefined);
      const protectedOperations = new Set(missing.filter(item => item.protection).map(item => item.operation));
      const needed = missing.map(item => {
        const target = item.target;
        const sessionEligible = !protectedOperations.has(item.operation) && task.policy?.permissions[item.operation] !== 'deny' && inConversationWorld(target);
        if (!target) return { ...item, sessionEligible };
        const { id, kind } = target;
        const object = after.objects.find(row => row.id === id) ?? before.objects.find(row => row.id === id);
        const label = kind === 'object' ? object && titleOf(after, object)
          : kind === 'resource' ? (after.resources.find(row => row.id === id) ?? before.resources.find(row => row.id === id))?.path
            : (after.definitions.find(row => row.id === id) ?? before.definitions.find(row => row.id === id))?.name;
        return { ...item, label, sessionEligible };
      });
      if (needed.length) this.putTask(id, { status: needed.some(r => task.policy?.permissions[r.operation] === 'deny' && !r.protection) ? 'blocked' : 'waiting', needed, step: '尚未应用，等待用户决定授权范围' });
      return needed;
    };
    if (this.closing || ['paused', 'cancelled'].includes(this.task(id).status)) {
      interrupt({ reason: '执行已暂停或关闭' });
      if (this.closing || ['paused', 'cancelled'].includes(this.task(id).status)) fail('TASK_HOLD', '任务仍处于暂停状态。');
    }
    if (check().length) {
      interrupt({ reason: '授权不足' });
      if (check().length) fail('PERMISSION_REQUIRED', '仍未获得本任务所需授权。', 403);
    }
  }
  private async compose(task: AgentTask) {
    const request = task.conversation!;
    const adapter = this.model.adapter(request.modelIdentity);
    let context = creationContext(this.workspace.queries, task, request);
    const currentQuotes = new Set(request.quotes.map(quote => canonical(quote)));
    const readKeys = new Set(task.reads.map(targetKey));
    const previous: ModelRequest['messages'] = this.tasks().filter(job => job.id !== task.id && !job.adoption && job.sessionId === task.sessionId && job.status === 'completed' &&
      job.conversation?.worldId === request.worldId && job.conversation.modelIdentity === request.modelIdentity &&
      job.conversation.quotes.every(quote => currentQuotes.has(canonical(quote))) && job.reads.every(target => readKeys.has(targetKey(target)))).slice(-4).flatMap(job => {
      const { prompt, reply } = job.conversation!;
      const summary = JSON.stringify({ message: reply!.message.slice(0, 2000), questions: reply!.questions,
        proposed: reply!.structure?.entries.map(entry => ({ key: entry.key, title: entry.title, concept: entry.concept, fields: entry.fields })),
        relations: reply!.structure?.relations.map(({ title, source, target }) => ({ title, source, target })),
        open: reply!.structure?.openQuestions }).slice(0, 12000);
      return [{ role: 'user' as const, content: prompt }, { role: 'assistant' as const, content: summary }];
    });
    const controller = new AbortController();
    this.modelCalls.set(task.id, controller);
    this.putTask(task.id, { step: '已核对读取授权，正在向配置的模型请求回复' });
    try {
      const checkAccess = () => {
        controller.signal.throwIfAborted();
        this.gate(task.id);
      };
      const reply = { ...await askCreationModel(adapter, task, request, async () => {
        // The model may spend time deciding to read, so check protections again before sending bytes.
        checkAccess();
        context = creationContext(this.workspace.queries, task, request);
        if (!request.phase) return context.content;
        return prepareReading(context.content, adapter, controller.signal, request.prompt, {
          load: index => this.db.prepare('SELECT offset, notes FROM agent_reading_notes WHERE taskId=? AND sourceIndex=?').get(task.id, index) as ReadingCheckpoint | undefined,
          save: (index, checkpoint, step) => {
            this.db.prepare('INSERT OR REPLACE INTO agent_reading_notes VALUES (?,?,?,?)').run(task.id, index, checkpoint.offset, checkpoint.notes);
            this.putTask(task.id, { step });
          },
        }, checkAccess);
      }, previous, controller.signal, () => context.content, checkAccess), basedOnRevision: context.revision };
      if (controller.signal.aborted) throw new AppError('MODEL_ABORTED', '模型请求已停止。', 502);
      let command: AgentTask['command'];
      try {
        this.workspace.queries.assertEditableWorld(request.worldId);
        if (request.mode === 'apply' && reply.blueprint && !context.canEdit) throw new AppError('MODEL_SOURCE_FORMAT', '当前蓝图必须保留原件，可以改用仅建议。', 422);
        if (request.mode === 'apply' && (reply.blueprint || reply.structure)) command = creationCommand(this.workspace.read(false), request.worldId, task.id, reply, task.reads);
      } catch (error) {
        if (error instanceof AppError && error.status < 500) {
          this.putTask(task.id, { conversation: { ...request, reply }, status: error.code === 'VERSION_CONFLICT' ? 'conflict' : 'failed',
            retryable: false, step: '建议尚未应用，请核对资料并重新准备', error: error.message });
        }
        throw error;
      }
      this.putTask(task.id, { conversation: { ...request, reply }, command, step: command ? '蓝图建议已准备，核对写入授权' : '回复已保存' });
    } finally { this.modelCalls.delete(task.id); }
  }
  private async pump() {
    if (this.closing) return;
    for (const session of this.read().sessions) {
      if (this.active.has(session.id)) continue;
      const task = this.tasks().find(t => t.sessionId === session.id && !terminal.has(t.status));
      if (!task || task.status !== 'queued') continue;
      const worldId = task.conversation?.worldId;
      const scoped = task.policy ? task.operationGrants ?? [] : worldId ? session.operationGrants?.[worldId] ?? [] : [];
      const full = task.policy ? task.fullWorldGrant : worldId ? session.fullWorldGrants?.includes(worldId) : undefined;
      this.putTask(task.id, { policy: task.policy ?? session.policy, operationGrants: scoped, fullWorldGrant: full, status: 'running', step: task.policy ? '继续原任务与原授权' : '开始并保存当前会话授权' });
      const run = this.run(task.id).finally(() => { this.active.delete(session.id); if (!this.closing) void this.pump(); }); this.active.set(session.id, run);
    }
  }
  private async run(id: string) {
    try {
      const config = { configurable: { thread_id: `agent-task:${id}` } }, saved = await this.graph.getState(config);
      const task = this.task(id);
      const prior = this.workspace.history().find(h => h.operationId === task.command?.operationId && h.actor === 'agent' && h.taskId === id);
      if (prior) { this.putTask(id, { status: 'completed', step: '核对已提交成果，未重复写入', receipt: { operationId: prior.operationId, revision: prior.revision } }); return; }
      await this.graph.invoke(!saved.createdAt || !saved.next.length ? { id } : saved.tasks.some(t => t.interrupts?.length) ? new Command({ resume: true }) : null, config);
      const result = await this.graph.getState(config), latest = this.task(id);
      if (!result.next.length && !result.tasks.some(t => t.interrupts?.length) && (latest.receipt || latest.result || latest.conversation?.reply) && !['cancelled', 'paused', 'waiting', 'blocked'].includes(latest.status)) this.putTask(id, { status: 'completed', step: latest.receipt ? '任务已完成，正式修改已保存' : latest.conversation ? '已保存 AI 回复' : '读取任务已完成', needed: [] });
    } catch (e) {
      const task = this.task(id);
      if (e instanceof AppError && e.code === 'PERMISSION_REQUIRED') return;
      if (e instanceof AppError && e.code === 'MODEL_ABORTED' && task.status === 'queued' && !this.closing) return;
      if (task.status === 'paused' || terminal.has(task.status)) return;
      const committed = this.workspace.history().find(h => h.operationId === task.command?.operationId && h.actor === 'agent' && h.taskId === id);
      if (committed) { this.putTask(id, { status: 'interrupted', step: '保存结果待核对，点击继续原任务', error: '正式修改可能已经生效，继续时只核对原操作。' }); return; }
      const conflict = e instanceof AppError && e.code === 'VERSION_CONFLICT';
      const retryable = !(e instanceof ZodError) && !(e instanceof AppError && e.status < 500);
      this.putTask(id, { status: this.closing ? 'interrupted' : conflict ? 'conflict' : 'failed', retryable: !conflict && retryable,
        step: this.closing ? '进度已保存，点击继续' : conflict || !retryable ? '尚未应用，请核对资料并重新准备方案' : '执行遇到故障，排除原因后可继续原任务', error: e instanceof Error ? e.message : '执行失败' });
    }
  }
  /** The future model tool receives only these explicit targets, never a complete workspace snapshot. */
  authorizedRead(id: string) {
    const task = this.task(id), state = this.workspace.read();
    if (task.status === 'completed') return task.result ?? [];
    if (task.status !== 'running' || !task.policy || missingPermissions(task, requirements({ ...task, command: undefined }, [], state, state), []).length) fail('PERMISSION_REQUIRED', '尚未授权本任务的读取范围。', 403);
    return task.reads.map(target => { this.targetExists(target); return { target, value: target.kind === 'object' ? state.objects.find(o => o.id === target.id) : target.kind === 'field' ? (target.objectId ? state.objects.find(o => o.id === target.objectId)?.fields[target.id] : state.objects.filter(o => target.id in o.fields).map(o => ({ id: o.id, values: o.fields[target.id] }))) : target.kind === 'definition' ? state.definitions.find(d => d.id === target.id) : state.resourceVersions.find(v => v.id === target.id && v.version === state.resources.find(r => r.id === target.id)?.version) }; });
  }
  async stop() { this.closing = true; for (const call of this.modelCalls.values()) call.abort(); await Promise.allSettled(this.active.values()); for (const task of this.tasks()) if (!terminal.has(task.status) && task.status !== 'paused') this.putTask(task.id, { status: 'interrupted', step: '进度已保存，点击继续原任务' }); }
}
