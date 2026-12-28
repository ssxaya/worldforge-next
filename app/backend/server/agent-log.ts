import { AsyncLocalStorage } from 'node:async_hooks';
import type { AgentLogExport } from '../../contracts/agent-log.ts';
import { chatWorld, type AgentTask } from '../../contracts/collaboration.ts';
import type { ModelSettings } from '../../contracts/creation-chat.ts';
import { API_VERSION } from '../../contracts/api.ts';
import { AppError } from '../core/errors.ts';
import type { AgentUsage } from '../../contracts/agent-log.ts';
import { addUsage, emptyUsage, type TaskUsage } from './agent-usage.ts';

type Run = AgentLogExport['runs'][number];
type Entry = { redacted?: boolean; run: Run; events: string[]; size: number };
type Scope = { log: AgentLog; taskId?: string; provider: string; revision: number; model: string; entry?: Entry };
const context = new AsyncLocalStorage<Scope>();
const now = () => new Date().toISOString();
const maxBytes = 16_000_000;
const maxEventBytes = 1_500_000;

// Only record application and SDK data, never transport options, headers or provider continuations.
function serialize(event: string, data: unknown) {
  return JSON.stringify({ at: now(), event, data }, (key, value) =>
    /^(providerData|reasoning|reasoning_content|encrypted_content|authorization|apiKey|headers)$/i.test(key) ? undefined : value);
}

export class AgentLog {
  constructor(readonly usage?:TaskUsage) {}
  private readonly startedAt = now();
  private readonly entries: Entry[] = [];
  private size = 0;
  private dropped = 0;

  scope<T>(taskId: string | undefined, settings: ModelSettings, action: () => T) {
    const { provider, revision, model } = settings;
    return context.run({ taskId, provider, revision, model, log: this }, action);
  }

  private trim() {
    while (this.entries.length > 200 || this.size > maxBytes) {
      // A creation run stays open while the SDK reads many manuscript sections.
      // Evict finished runs first. If only active runs remain, keep their latest events.
      const finished = this.entries.findIndex(entry => entry.run.status !== 'running');
      if (finished < 0 && this.entries.length <= 200) {
        const largest = this.entries.reduce((a, b) => a.size > b.size ? a : b);
        const removed = Buffer.byteLength(largest.events.shift()!);
        largest.run.truncated = true;
        largest.size -= removed;
        this.size -= removed;
        continue;
      }
      const [removed] = this.entries.splice(Math.max(0, finished), 1);
      this.size -= removed!.size;
      removed!.events.length = 0;
      this.dropped++;
    }
  }

  begin(run: Run) {
    const entry: Entry = { run, events: [], size: 0 };
    this.entries.push(entry);
    this.trim();
    return entry;
  }

  // A tool result can already be in the SDK trace when its protection changes.
  // Retain timing and counts, never replay the discarded input on a later retry.
  redactTask(taskId: string) {
    for (const entry of this.entries) if (entry.run.taskId === taskId) {
      this.size -= entry.size;
      entry.events.length = entry.size = 0;
      entry.redacted = entry.run.truncated = true;
    }
  }

  append(entry: Entry, event: string, data: unknown) {
    if (entry.redacted || !this.entries.includes(entry)) return;
    try {
      let json = serialize(event, data);
      if (Buffer.byteLength(json) > maxEventBytes) {
        entry.run.truncated = true;
        json = serialize(event, { truncated: true, originalBytes: Buffer.byteLength(json), preview: json.slice(0, 200_000) });
      }
      const size = Buffer.byteLength(json);
      entry.events.push(json);
      entry.size += size;
      this.size += size;
      this.trim();
    } catch { entry.run.truncated = true; }
  }

  export(mode: AgentLogExport['mode'], tasks: AgentTask[], conversation?: AgentLogExport['conversation']): AgentLogExport {
    const full = mode === 'full';
    const matching = conversation ? tasks.filter(task =>
      task.sessionId === conversation.sessionId && chatWorld(task) === conversation.worldId) : [...tasks];
    const ids = conversation && new Set(matching.map(task => task.id));
    if (conversation && !ids?.has(conversation.taskId)) throw new AppError('NOT_FOUND', '当前对话中找不到此任务。', 404);
    matching.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const recent = conversation ? matching : matching.slice(0, 100);
    const runs = ids ? this.entries.filter(({ run }) => run.taskId && ids.has(run.taskId)) : this.entries;
    return {
      mode, apiVersion: API_VERSION, exportedAt: now(), startedAt: this.startedAt, droppedRuns: this.dropped,
      ...(conversation ? { conversation } : {}), totalTasks: matching.length,
      tasks: recent.map(t => ({
        usage: this.usage?.read(t.id),
        executionId: t.worldAgent?.executor === 'agents-sdk-v1' ? t.worldAgent.delegation?.executionId : undefined,
        id: t.id, sessionId: t.sessionId, status: t.status, version: t.version, createdAt: t.createdAt, updatedAt: t.updatedAt,
        kind: t.conversation ? 'creation' : t.worldAgent?.executor === 'typescript-check-v1' ? 'check' :
          t.worldAgent ? 'assistant' : t.checkEdit ? 'check-edit' : t.adoption ? 'adoption' : t.intent,
        retryable: t.retryable, hasError: Boolean(t.error),
        ...(full ? { details: { title: t.title, step: t.step, error: t.error, partialReply: t.partialReply, conversation: t.conversation,
          worldAgent: t.worldAgent, needed: t.needed, receipt: t.receipt, checkEdit: t.checkEdit, adoption: t.adoption, rework: t.rework, reworkResult: t.reworkResult } } : {}),
      })),
      runs: runs.map(({ run, events }) => ({
        ...run, ...(run.status === 'running' ? { elapsedMs: Math.max(0, Date.now() - Date.parse(run.startedAt)) } : {}),
        ...(full ? { details: events.map(value => JSON.parse(value)) } : {}),
      })),
    };
  }
}

export function currentRun() { return context.getStore()?.entry?.run; }
export function countUsage(delta:Partial<AgentUsage>) {
  const scope = context.getStore();
  if (!scope) return;
  const usage = scope.entry?.run.usage;
  if (usage) addUsage(usage,delta);
  if (scope.taskId) scope.log.usage?.add(scope.taskId,delta);
}
export function logEvent(event: string, data: unknown) {
  const scope = context.getStore();
  if (scope?.entry) scope.log.append(scope.entry, event, data);
}

export async function recordAgentRun<T>(agent: string, signal: AbortSignal | undefined, action: () => Promise<T>) {
  const scope = context.getStore();
  if (!scope) return action();
  const { taskId, provider, revision } = scope;
  const run: Run = { taskId, provider, revision, agent, startedAt: now(), elapsedMs: 0, status: 'running',
    requests: 0, bytesReceived: 0, toolCalls: 0, truncated: false, usage:emptyUsage() };
  const entry = scope.log.begin(run);
  return context.run({ ...scope, entry }, async () => {
    logEvent('model', scope.model);
    try {
      const result = await action();
      run.status = 'completed';
      return result;
    } catch (error) {
      run.errorCode = error instanceof AppError ? error.code : 'AGENT_ERROR';
      logEvent('error', error instanceof AppError ? { code: error.code, message: error.message } : { code: run.errorCode });
      run.status = signal?.aborted ? 'aborted' : 'failed';
      countUsage(run.status==='aborted' ? {cancellations:1} : {failures:1,timeouts:Number(run.errorCode==='MODEL_TIMEOUT')});
      throw error;
    } finally { run.elapsedMs = Math.max(0, Date.now() - Date.parse(run.startedAt)); }
  });
}
