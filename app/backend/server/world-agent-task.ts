import { promptText } from './prompts.ts';
import {runWorldReview,type ReviewNotes} from './world-review.ts';
import { wikiAccess } from './wiki-agent.ts';
import type { AgentTask, Requirement, Target } from '../../contracts/collaboration.ts';
import type { WorldAgentWork, WorldEvidence, WorldSource } from '../../contracts/world-agent.ts';
import { missingPermissions, queryGrantKey, resourceScope, readRequirements } from '../core/authorization.ts';
import type { WorkspaceState } from '../../contracts/workspace.ts';
import { AppError } from '../core/errors.ts';
import type { CreationModel } from './creation-model.ts';
import { askWorldAgent, evidencePosition } from './world-agent.ts';
import { runWorldCheck } from './world-check.ts';
import { WorldEvidenceReader } from './world-evidence.ts';
import type { WorkspaceRepository } from './workspace.ts';

export async function executeWorldAgentTask(work: WorldAgentWork, model: CreationModel, workspace: WorkspaceRepository,
  currentTask: () => AgentTask, protections: () => Parameters<typeof missingPermissions>[2],
  update: (patch: Partial<AgentTask>) => void, signal: AbortSignal, previousTurns: { user: string; assistant: string }[], notes?:ReviewNotes) {
  const { worldId } = work.request;
  const reader = new WorldEvidenceReader(workspace, worldId);
  const pending = new Map<string, Requirement>();
  const reviewed = new Map<string, WorldSource>();
  const seen = new Map<string, WorldSource>();
  const adapter = () => model.adapter(work.modelIdentity, currentTask().effort);

  const queryGrant = queryGrantKey(worldId);
  function canRead(task: AgentTask) {
    return Boolean(task.fullWorldGrant || task.grants.includes(queryGrant) ||
      task.policy?.permissions.read !== 'deny' && task.operationGrants?.includes('read'));
  }
  function authorizeQuery() {
    const task = currentTask();
    if (canRead(task) || task.policy?.configured && task.policy.permissions.read === 'allow') return;
    pending.set(queryGrant, {key:queryGrant,operation:'read',label:'本轮查询当前世界未保护的内容',
      sessionEligible:task.policy?.permissions.read !== 'deny'});
    throw new AppError('PERMISSION_REQUIRED','需要授权查询当前世界。',403);
  }
  function readAllowed(targets: Target[], versionScope: string, state: Pick<WorkspaceState,'objects'>, probe = false) {
    signal.throwIfAborted();
    const task = currentTask();
    const needed = readRequirements(targets)
      .map(item => ({ ...item, key: `${item.key}:${versionScope}` }));
    const missing = missingPermissions(task, needed, protections(), () => canRead(task), state);
    if (!probe) for (const item of missing) pending.set(item.key, { ...item, sessionEligible: !item.protection && task.policy?.permissions.read !== 'deny' });
    return missing.length === 0;
  }

  function sourceAllowed(source: WorldSource, probe = false) {
    reader.current(source);
    if (!probe) reviewed.set(source.resourceId, source);
    const objects = workspace.queries.resourceOwnerObjects(worldId, source.resourceId);
    const targets: Target[] = [{ kind: 'resource', id: source.resourceId }, ...objects.map(({id}) => ({ kind: 'object' as const, id }))];
    const allowed = readAllowed(targets, resourceScope(source.resourceId,source.version), {objects}, probe);
    if (allowed && !probe) seen.set(source.resourceId, source);
    return allowed;
  }

  let wiki: ReturnType<typeof wikiAccess> | undefined;

  function waitForPermission(message?:string) {
    if (!pending.size) return false;
    signal.throwIfAborted();
    const needed = [...pending.values()];
    const protectedRead = needed.some(item => item.protection);
    update({ status: currentTask().policy?.permissions.read === 'deny' ? 'blocked' : 'waiting',
      needed: needed.map(item => ({ ...item, sessionEligible: !protectedRead && item.sessionEligible })), step: message??'需要授权读取候选资料' });
    return true;
  }

  function verifyIssued() {
    signal.throwIfAborted();
    const state = currentTask();
    if (state.status !== 'running') throw new AppError('TASK_HOLD', '任务已停止。', 409);
    const sources = [...seen.values()];
    const before = pending.size;
    wiki?.verify();
    const permitted = sources.map(s => sourceAllowed(s)).every(Boolean);
    if (!permitted || pending.size > before) throw new AppError('PERMISSION_REQUIRED', '读取权限已有变化，请重新确认。', 403);
  }

  try {
    workspace.queries.assertEditableWorld(worldId);
    // Resolve the same connection on every execution, even if a check happens to need only rules.
    model.adapter(work.modelIdentity);
    if (work.executor === 'typescript-check-v1') {
      update({ step: '正在核对材料和版本' });
      const findings = await runWorldCheck(work.request, reader, adapter, sourceAllowed, signal, verifyIssued,
        () => update({ step: '正在比较已获准的原文' }));
      signal.throwIfAborted();
      if (waitForPermission()) {
        update({ worldAgent: { ...work, findings } });
        return;
      }
      update({ worldAgent: { ...work, findings }, status: 'completed', needed: [], step: '检查结果已保存' });
      return;
    }
    if(work.review){
      if(!notes)throw new AppError('TASK_STATE','找不到核对笔记存储。',409);
      await runWorldReview(work,reader,adapter,signal,notes,sourceAllowed,update,waitForPermission);
      return;
    }
    for (const source of work.reviewedSources ?? []) reader.current(source);
    // A plain text exchange should not load the Wiki catalogue.
    const getWiki = () => wiki ??= wikiAccess(workspace, worldId, currentTask(), readAllowed);
    const objects = work.request.objects.flatMap(item => getWiki().reference(item));
    for (const source of work.request.sources) sourceAllowed(source);
    const restored: WorldEvidence[] = [];
    for (const source of work.restoredEvidence ?? []) {
      const selection = work.request.sources.find(item => item.resourceId === source.resourceId);
      if (!source.range || selection && (selection.version !== source.version || selection.range &&
          (source.range.start < selection.range.start || source.range.end > selection.range.end)))
        throw new AppError('VERSION_CONFLICT', '原任务证据与引用范围不一致，请重新引用。', 409);
      if (!sourceAllowed(source)) continue;
      const item = await reader.read(source, source.range.start, source.range.end - source.range.start);
      if (item) restored.push(item);
    }
    if (waitForPermission()) return;
    update({ step: '正在向配置的模型请求回复' });
    const prompt = objects.length || work.request.sources.length || restored.length || previousTurns.length
      ? JSON.stringify({ question: work.request.prompt, referencedObjects: objects, referencedSources: work.request.sources,
        verifiedEvidence: restored, previousTurns })
      : work.request.prompt;
    const lookups = new Map(work.completedLookups?.map(item => [item.key, item]));
    let toolProgress = work.toolProgress;
    const checkpoint = (evidence: WorldEvidence[]) => ({ ...work, toolProgress, reviewedSources: [...reviewed.values()],
      restoredEvidence: evidence.map(evidencePosition), completedLookups: [...lookups.values()].slice(-24) });
    const searchOnly = work.request.searchOnly || work.request.delivery === 'read';
    const access = {
      searchOnly, authorizeQuery, wiki: getWiki, wikiResult: () => wiki?.result() ?? {}, verify: verifyIssued,
      search: sourceAllowed, probe: (source: WorldSource) => sourceAllowed(source,true),
      read: (source: WorldSource) => workspace.queries.ownedResource(worldId, source.resourceId)?.version === source.version && sourceAllowed(source),
      beforeRequest: (evidence: WorldEvidence[]) => {
        verifyIssued();
        if (reviewed.size) update({ worldAgent: checkpoint(evidence) });
      },
    };
    let streamed = '', sentAt = 0;
    const stream = (delta: string) => {
      // A model cannot know whether a pending write will be authorized.
      if (work.request.delivery === 'delegate' && (wiki?.result().edit || wiki?.result().wiki || wiki?.result().wikiRevision)) return;
      streamed = (streamed + delta).slice(0, 16000);
      if (Date.now() - sentAt < 180 || pending.size) return;
      verifyIssued();
      update({ partialReply: streamed });
      sentAt = Date.now();
    };
    const policy = currentTask().policy;
    const scope = policy?.contribution === 'create' ? promptText('world.policy','policy145_1') : policy?.contribution === 'expand'
      ? promptText('world.policy','policy146_0') : promptText('world.policy','policy146_1');
    const initiative = policy?.initiative === 'advance'
      ? promptText('world.policy','policy148_0')
      : policy?.initiative === 'suggest' ? promptText('world.policy','policy149_1') : promptText('world.policy','policy149_2');
    const delivery = work.request.delivery === 'delegate'
      ? promptText('world.policy','policy151_0')
      : promptText('world.policy','policy152_0');
    const ask = () => askWorldAgent(adapter(), reader, access, prompt, signal, stream, {
      progress: toolProgress, onProgress: value => {
        toolProgress = value;
        const current = currentTask().worldAgent;
        if (current?.executor === 'agents-sdk-v1') update({ worldAgent: { ...current, toolProgress } });
      },
      taskId: currentTask().id, sessionId: currentTask().sessionId,
      proposeCheck: !searchOnly && (policy?.initiative === 'suggest' || policy?.initiative === 'advance' || /检查|核对|一致性/.test(work.request.prompt)),
      priorEvidence: restored, instructions: [scope, initiative, delivery].join('\n'), quotedSources: work.request.sources, completedLookups: work.completedLookups,
      onLookup: lookup => lookups.set(lookup.key, lookup),
    });
    let reply: Awaited<ReturnType<typeof askWorldAgent>>;
    try { reply = await ask(); }
    catch (error) {
      if (!(error instanceof AppError) || error.code !== 'MODEL_TOOL_UNSUPPORTED' || streamed || toolProgress?.calls ||
          work.request.searchOnly || work.request.sources.length || work.request.objects.length || restored.length || /检查|核对|一致性|原文|资料|写入|搜索|查找|条目|创建|修改|wiki/i.test(work.request.prompt)) throw error;
      update({ step: '当前模型只支持文字对话' });
      const plain = await askWorldAgent(adapter(), reader, access, work.request.prompt, signal, stream, { textOnly: true });
      reply = { ...plain, message: `当前模型连接不支持资料工具。\n\n${plain.message}` };
    }
    verifyIssued();
    if (waitForPermission()) return;
    update({ worldAgent: { ...checkpoint(reply.evidence), reply }, status: 'completed', needed: [], step: '已保存 AI 回复' });
  } catch (error) {
    if (signal.aborted) throw new AppError('MODEL_ABORTED', '模型请求已停止。', 502);
    if (error instanceof AppError && error.code === 'PERMISSION_REQUIRED' && waitForPermission()) return;
    throw error;
  }
}
