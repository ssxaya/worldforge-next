import type { WorkspaceCommand, Receipt } from './workspace.ts';
import type { EffortMode, CreationConversation, CreationRequest, CreationStructure } from './creation-chat.ts';
import type { WorldAgentRequest, WorldAgentWork, WorldCheckEdit, WorldCheckRequest } from './world-agent.ts';
export const operations = ['read', 'create', 'modify', 'delete', 'save', 'apply'] as const;
export type Operation = typeof operations[number];
export type Permission = 'allow' | 'ask' | 'deny';
export interface Policy {
  configured: boolean; initiative: 'respond' | 'suggest' | 'advance'; contribution: 'organize' | 'expand' | 'create';
  permissions: Record<Operation, Permission>; version: number;
}
export const chatWorld = (task: AgentTask) => task.conversation?.worldId ?? task.worldAgent?.request.worldId ?? task.wikiEdit?.worldId ?? task.command?.worldId ?? task.originalCommand?.worldId;
export interface Session { id: string; name: string; policy: Policy; operationGrants?: Record<string, Operation[]>; fullWorldGrants?: string[] }
export interface Target { kind: 'object' | 'field' | 'resource' | 'definition'; id: string; objectId?: string }
export interface Protection { key: string; target: Target; enabled: boolean; version: number }
export interface Requirement { key: string; operation: Operation; target?: Target; reason?: string; protection?: string; label?: string; sessionEligible?: boolean }
export type AgentTaskStatus = 'queued' | 'running' | 'waiting' | 'blocked' | 'paused' | 'interrupted' | 'conflict' | 'failed' | 'completed' | 'cancelled';
type EffortLevel = 'low' | 'medium' | 'high';
export interface ReworkTarget { key: string; start?: number; end?: number }
export interface ReworkRequest {
  worldId: string; proposalId: string; batch?: number; versionId?: string;
  feedback: string; targets: ReworkTarget[];
}
export interface ReworkCandidate { blueprint?: string; structure?: CreationStructure }
export interface Decision { key: string; choice: 'current' | 'proposed' | 'manual'; value?: unknown[] }
export interface AgentTask {
  comparison?: { revision:number; fields:{ key:string; label:string; before:unknown[]; current:unknown[]; proposed:unknown[] }[] };
  resolution?: string[];
  originalCommand?: WorkspaceCommand;
  effort?: {
    version: 1; mode: EffortMode; protocol: 'responses' | 'chat' | 'claude' | 'gemini';
    source: 'service' | 'catalog' | 'packaged' | 'rejected';
    budgets?: Record<EffortLevel, number>;
    main?: EffortLevel; low?: EffortLevel; medium?: EffortLevel; high?: EffortLevel;
    rejected?: true; useDefault?: true;
  };
  id: string; sessionId: string; title: string; intent: 'read' | 'change'; reads: Target[]; command?: WorkspaceCommand;
  status: AgentTaskStatus; step: string; version: number; policy?: Policy; grants: string[]; needed: Requirement[];
  operationGrants?: Operation[];
  fullWorldGrant?: boolean;
  requestedFullWorldGrant?: true;
  createdAt: string; updatedAt: string; receipt?: Receipt; result?: { target: Target; value: unknown }[]; error?: string;
  /** Failed tasks may retry their unchanged plan; absent on legacy failures means recheck on resume. */
  retryable?: boolean;
  conversation?: CreationConversation;
  promptVersion?: string; promptKeys?: string[];
  creationSkills?: { name: string; version: number }[];
  creationExecutor?: 'agents-sdk-v1';
  creationPreview?: import('./creation-chat.ts').CreationPreviewMarker;
  hasSavedProposal?: true;
  reviewOnly?: true;
  creationBaseline?: { resourceId: string; version: number } | null;
  worldAgent?: WorldAgentWork;
  /** Unverified draft text only. Never a status or a write receipt. */
  partialReply?: string;
  wikiEdit?: { proposalId: string; worldId: string; entryId: string; sourceIds: string[];
    selectedItems?: string[]; selectedIds?: string[]; ranges?: { resourceId: string; version: number; start: number; end: number; cited: boolean }[] };
  checkEdit?: WorldCheckEdit;
  rework?: ReworkRequest;
  reworkResult?: ReworkCandidate;
  adoption?: { batch?: number; proposalId: string; versionId?: string; blueprint?: string; structure?: CreationStructure };
}
export interface CollaborationView { eventId: number; defaults: Policy; sessions: Session[]; protections: Protection[]; tasks: AgentTask[]; worldAgentEnabled?: boolean }
export type AgentAction =
  | {type:'task.resolve'; id:string; expectedVersion:number; revision:number; decisions:Decision[]}
  | { type: 'policy.update'; sessionId?: string; expectedVersion: number; policy: Omit<Policy, 'version'> }
  | { type: 'session.create'; id: string; name: string }
  | { type: 'session.clear-operation-grants'; id: string; worldId: string }
  | { type: 'protection.set'; target: Target; enabled: boolean; expectedVersion: number }
  | { type: 'task.enqueue'; id: string; sessionId: string; title: string; intent: 'read' | 'change'; reads: Target[]; command?: WorkspaceCommand }
  | { type: 'task.compose'; id: string; sessionId: string; request: CreationRequest; authorizeWorld?: true }
  | { type: 'task.world-agent'; id: string; sessionId: string; request: WorldAgentRequest }
  | { type: 'task.world-check'; id: string; sessionId: string; request: WorldCheckRequest }
  | { type: 'task.decline-check'; id: string; expectedVersion: number }
  | { type: 'task.check-decision'; id: string; expectedVersion: number; decision: 'keep' | 'dismiss' }
  | { type: 'task.wiki-revise'; id: string; proposalId: string; selectedIds: string[] }
  | { type: 'task.wiki-apply'; id: string; proposalId: string; selectedItems?:string[] }
  | { type: 'task.check-apply'; id: string; edit: WorldCheckEdit }
  | { type: 'task.rework'; id: string; request: ReworkRequest }
  | { type: 'task.adopt'; batch?: number; id: string; proposalId: string; versionId?: string; blueprint?: string; structure?: CreationStructure }
  | { type: 'task.allow-operation'; id: string; expectedVersion: number; operation: Operation }
  | { type:'task.exclude-source';id:string;expectedVersion:number;resourceId:string }
  | { type: 'task.reject'; id: string; expectedVersion: number }
  | { type: 'task.approve' | 'task.pause' | 'task.resume' | 'task.cancel'; id: string; expectedVersion: number; budget?: number; reviewOnly?: true; useDefaultEffort?: true };
