import { z } from 'zod';

export const agentLogRequest = z.strictObject({
  mode: z.enum(['summary', 'full']),
  conversation: z.strictObject({ worldId: z.uuid(), sessionId: z.uuid(), taskId: z.uuid() }).optional(),
});
const count = z.number().int().nonnegative();
export const usageSchema = z.object({
  requests: count, httpAttempts: count, bytesSent: count, completed: count, vectorAttempts: count,
  toolCalls: count, measured: count, inputTokens: count.nullable(), outputTokens: count.nullable(),
  cachedTokens: count.nullable(), cacheMeasured: count, corrections: count, fallbacks: count,
  instructionBytes: count, toolBytes: count, inputBytes: count, toolResultBytes: count, repeatedResultBytes: count,
  failures: count, cancellations: count, timeouts: count,
});
export type AgentUsage = z.infer<typeof usageSchema>;
const task = z.object({
  usage: usageSchema.optional(), executionId: z.uuid().optional(),
  id: z.uuid(), sessionId: z.uuid(), status: z.string(), kind: z.string(), version: count,
  createdAt: z.string(), updatedAt: z.string(), retryable: z.boolean().optional(), hasError: z.boolean(),
  details: z.unknown().optional(),
});
const run = z.object({
  usage: usageSchema.optional(), firstOutputMs: count.optional(),
  taskId: z.uuid().optional(), agent: z.string(), provider: z.string(), revision: count,
  startedAt: z.string(), elapsedMs: count, status: z.enum(['running', 'completed', 'failed', 'aborted']),
  requests: count, bytesReceived: count, httpStatus: count.optional(), toolCalls: count, errorCode: z.string().optional(),
  details: z.array(z.object({ at: z.string(), event: z.string(), data: z.unknown() })).optional(),
  truncated: z.boolean(),
});
export const agentLogSchema = agentLogRequest.extend({
  apiVersion: z.string(), exportedAt: z.string(), startedAt: z.string(), droppedRuns: count, totalTasks: count,
  tasks: z.array(task), runs: z.array(run).max(200),
});
export type AgentLogExport = z.infer<typeof agentLogSchema>;
