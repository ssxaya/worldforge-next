export interface SourceQuote {
  worldId: string;
  resourceId: string;
  version: number;
  start?: number;
  end?: number;
}

export interface CreationRequest {
  bodyEnabled?: boolean;
  phase?: 'foundation' | 'refine';
  workbench?: true;
  entryIds?: string[];
  worldId: string;
  prompt: string;
  quotes: SourceQuote[];
  materials?: import('./space-materials.ts').MaterialMode;
  mode: 'suggest' | 'apply';
  expectedModelRevision: number;
}

export interface CreationReply {
  /** Server-only reasons why this result requires explicit review before adoption. */
  reviewNotes?: string[];
  message: string;
  blueprint?: string;
  structure?: CreationStructure;
  questions?: CreationQuestion[];
  assessment?: { established: string[]; deferred: string[] };
  batchCount?: number;
  coverage?: number;
  candidateCount?: number;
  basedOnRevision?: number;
}

export interface CreationQuestion {
  title: string;
  description?: string;
  options: string[];
}

export interface CreationStructure {
  entries: { key: string; title: string; existingId?: string; concept?: string; basis?: CreationBasis; body?: string; fields?: { name: string; value: string; fieldId?:string; operation?:'append'|'replace'|'remove'|'fill' }[] }[];
  relations: { title: string; source: string; target: string; basis?: CreationBasis }[];
  openQuestions?: string[];
}

export type CreationBasis = { kind: 'idea' | 'blueprint' | 'source' | 'candidate'; excerpt?: string; sourceIndex?: number; start?: number; end?: number };

/** Counts only. The task control version is independent of the preview sequence. */
export interface CreationPreviewMarker {
  sequence: number;
  stage: 'materials' | 'proposal' | 'final';
  entries: number;
  relations: number;
  batchCount: number;
}

export interface CreationPreviewRequest {
  worldId: string;
  sessionId: string;
  taskId: string;
  source: 'proposal' | 'material';
  batch?: number;
  knownSequence?: number;
  key?: string;
  expectedSequence?: number;
}

export interface CreationPreview {
  sequence: number;
  status: 'snapshot' | 'detail' | 'unchanged' | 'empty' | 'final' | 'refresh';
  structure?: CreationStructure;
  missing?: number;
  omitted?: number;
  bodyKeys?: string[];
  entry?: CreationStructure['entries'][number];
}

export interface CreationConversation extends CreationRequest {
  modelIdentity: string;
  reply?: CreationReply;
}

export const modelProviders = {
  openai: { label: 'OpenAI / GPT', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { label: 'Anthropic / Claude', baseUrl: 'https://api.anthropic.com/v1' },
  google: { label: 'Google / Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com' },
  zhipu: { label: '智谱 / GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
  custom: { label: '自定义 OpenAI 兼容', baseUrl: '' },
} as const;

export type ModelProvider = keyof typeof modelProviders;

export type ModelDiscoveryInput = Omit<ModelSettingsInput, 'model' | 'effortMode'> & { refresh?: boolean; cachedOnly?: boolean };
export interface ModelCatalog {
  models: { id: string; name?: string; generation: 'supported' | 'unknown'; levels?: string[] }[];
  fetchedAt: number;
  stale: boolean;
  warning?: string;
}

export const manualLevels = ['low', 'medium', 'high'] as const;
export const effortModes = ['auto', 'default', ...manualLevels] as const;
export type EffortMode = typeof effortModes[number];

export interface ModelSettings {
  provider: ModelProvider;
  baseUrl: string;
  model: string;
  configured: boolean;
  usesApiKey: boolean;
  effortMode?: EffortMode;
  effortLevels?: (typeof manualLevels[number])[];
  historyId?: string;
  vectorService?: string;
  revision: number;
  configurationWarning?: string;
}

export interface ModelSettingsInput {
  provider?: ModelProvider;
  baseUrl?: string;
  model: string;
  apiKey?: string;
  noApiKey?: boolean;
  effortMode?: EffortMode;
  expectedRevision: number;
}
