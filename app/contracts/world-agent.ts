export interface WorldSource {
  resourceId: string;
  version: number;
}

export interface WorldCheckSource extends WorldSource {
  range?: { start: number; end: number };
}

export interface WorldLookup {
  key: string;
  evidence: WorldCheckSource[];
}

export interface WorldEvidence extends WorldSource {
  worldId: string;
  path: string;
  objectId?: string;
  start: number;
  end: number;
  excerpt: string;
}

export interface WorldAgentRequest {
  worldId: string;
  prompt: string;
  sources: WorldCheckSource[];
  objects: { id: string; version: number }[];
  expectedModelRevision: number;
}

export interface WorldCheckRequest {
  worldId: string;
  question: string;
  sources: WorldCheckSource[];
  proposalId?: string;
  expectedModelRevision: number;
}

export interface WorldCheckFinding {
  rule: 'source-missing' | 'source-version' | 'insufficient-evidence' | 'meaning' | 'permission-required';
  message: string;
  source?: WorldSource;
  evidence?: WorldEvidence[];
  suggestion?: { evidenceIndex: number; replacement: string };
}

export interface WorldCheckEdit {
  checkId: string;
  findingIndex: number;
  evidenceIndex: number;
  replacement: string;
}

export type WorldAgentWork = {
  executor: 'agents-sdk-v1';
  modelIdentity: string;
  request: WorldAgentRequest;
  reviewedSources?: WorldSource[];
  restoredEvidence?: WorldCheckSource[];
  completedLookups?: WorldLookup[];
  checkDeclined?: true;
  toolProgress?: { calls: number; skills: { name: string; version: number }[] };
  reply?: { message: string; evidence: WorldEvidence[]; check?: { question: string; sources: WorldCheckSource[] } };
} | {
  executor: 'typescript-check-v1';
  modelIdentity: string;
  request: WorldCheckRequest;
  findings?: WorldCheckFinding[];
  decision?: 'keep' | 'dismiss';
};
