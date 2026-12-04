export interface SourceQuote {
  worldId: string;
  resourceId: string;
  version: number;
  start?: number;
  end?: number;
}

export interface CreationRequest {
  worldId: string;
  prompt: string;
  quotes: SourceQuote[];
  mode: 'suggest' | 'apply';
  expectedModelRevision: number;
}

export interface CreationReply {
  message: string;
  blueprint?: string;
  structure?: CreationStructure;
  questions?: CreationQuestion[];
  basedOnRevision?: number;
}

export interface CreationQuestion {
  title: string;
  description?: string;
  options: string[];
}

export interface CreationStructure {
  entries: { key: string; title: string; body?: string; fields?: { name: string; value: string }[] }[];
  relations: { title: string; source: string; target: string }[];
  openQuestions?: string[];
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

export interface ModelSettings {
  provider: ModelProvider;
  baseUrl: string;
  model: string;
  configured: boolean;
  usesApiKey: boolean;
  revision: number;
  configurationWarning?: string;
}

export interface ModelSettingsInput {
  provider?: ModelProvider;
  baseUrl?: string;
  model: string;
  apiKey?: string;
  noApiKey?: boolean;
  expectedRevision: number;
}
