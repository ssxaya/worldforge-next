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

export interface ReviewCheckpoint {
  limit:number; used:number; done:number[]; excluded:number[]; waiting:number[]; current?:number; offset?:number;
}
export interface WorldAgentRequest {
  reviewLimit?:number;
  delivery?: 'read' | 'preview' | 'delegate';
  searchOnly?: true;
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
  coverage?: (WorldSource & { start:number; end:number; size:number })[];
  choices?: { start:number; context:string }[];
  suggestion?: { evidenceIndex: number; replacement: string };
}

export interface WorldCheckEdit {
  start?: number;
  checkId: string;
  findingIndex: number;
  evidenceIndex: number;
  replacement: string;
}

export interface QueryCoverage {
  key: string; query: string; kind: 'wiki' | 'text'; mode?: 'all' | 'link' | 'mention';
  offset: number; next: number | null; ids: string[]; partial: boolean;
}

export interface WikiMatch { id: string; title: string; version: number; explicit: boolean }
export interface WikiProposal {
  revision: number; targetId: string | null; title: string; append: string;
  fields: { id: string; name: string; value: string; previous?: string }[];
  relation?: { name: string; otherId: string; otherTitle: string; direction: 'in' | 'out' };
  basis: 'source' | 'user' | 'inference' | 'creation'; reason: string; sourceIds: string[];
}

export interface CompositeInput {
  action:'edit'|'create'|'copy'|'folder'; targetId:string|null; title:string|null; aliasField:string|null;
  fields:{name:string;op:'set'|'add'|'remove'|'clear'|'unset';values:string[]}[];
  locations:{op:'add'|'remove'|'move'|'clear';id:string|null}[];
  bodies:{resourceId:string;version:number;start:number;end:number;original:string;replacement:string;detach:boolean}[];
}
export interface IdentityInput {
  action:'identity'; op:'unlink'|'delete'|'reverse'|'endpoints'|'merge'|'split'|'connect';
  targetId:string|null;otherId:string|null;title:string|null;from:string[];to:string[];
  fields:{fieldId:string;mode:'keep'|'source'|'combine'}[];
  redirects:{ownerId:string;fieldId:string}[];
}
export interface BatchInput {
  action:'batch'; targetId:null;
  template:{id:string;add:string[];remove:string[]}|null;
  edits:CompositeInput[]; identities:IdentityInput[];
  fill:{prefix:string;source:string;field:string}|null;
  definition:{op:'create'|'alter'|'delete';id:string|null;name:string;type:'number'|'text'|'boolean'|'choice';
    comment:string|null;constraints:string|null;replace:{from:string;to:string}[]}|null;
}
export interface SpaceInput {
  action:'space';op:'save'|'move'|'copy'|'replace'|'archive'|'delete';
  targetId:string|null;version:number|null;path:string|null;text:string|null;
}
export interface WikiEditProposal {
  revision:number; entryId:string; title:string; basis:WikiProposal['basis']; reason:string;
  input:CompositeInput | IdentityInput | BatchInput | SpaceInput; notes?:string[];
  items:{id:string;label:string;before:string;after:string}[];
}

export interface WikiRevision {
  worldId: string; revision: number; targetId: string; title: string; resourceId: string; version: number;
  changes: import('./wiki-revision.ts').WikiChange[];
}

export type WorldAgentWork = {
  executor: 'agents-sdk-v1';
  modelIdentity: string;
  request: WorldAgentRequest;
  delegation?: { kind: 'read' | 'preview' | 'execute'; reason: string; executionId?: string };
  reviewedSources?: WorldSource[];
  restoredEvidence?: WorldCheckSource[];
  completedLookups?: WorldLookup[];
  checkDeclined?: true;
  review?:ReviewCheckpoint;
  toolProgress?: { calls: number; skills: { name: string; version: number }[] };
  reply?: { historyHits?:{revision:number;operationId:string}[];graphIds?:string[]; edit?: WikiEditProposal; coverage?: QueryCoverage[]; wikiReads?: { kind: 'object' | 'definition' | 'field' | 'resource'; id: string }[]; matches?: WikiMatch[]; wiki?: WikiProposal; wikiRevision?: WikiRevision; message: string; evidence: WorldEvidence[]; check?: { question: string; sources: WorldCheckSource[] } };
} | {
  executor: 'typescript-check-v1';
  modelIdentity: string;
  request: WorldCheckRequest;
  findings?: WorldCheckFinding[];
  decision?: 'keep' | 'dismiss';
};
