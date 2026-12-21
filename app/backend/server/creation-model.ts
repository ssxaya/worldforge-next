import { promptText } from './prompts.ts';
import { availableLevels, planEffort, selectedEffort, type TargetEffort, type EffortPlan } from './model-effort.ts';
import { ModelCatalogStore } from './model-catalog.ts';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.ts';
import { effortModes, manualLevels, modelProviders, type ModelProvider, type ModelDiscoveryInput, type ModelSettings, type ModelSettingsInput } from '../../contracts/creation-chat.ts';
import type { Model } from '@openai/agents-core';
import { nativeModel } from './native-model.ts';
import { runTextAgent } from './agent-runtime.ts';
import { openAIModel } from './openai-model.ts';
import { ClaudeAdapter } from './claude-adapter.ts';
import { GeminiAdapter } from './gemini-adapter.ts';

export interface ModelConfig { effortMode?: ModelSettings['effortMode']; historyId?: string; provider?: ModelProvider; baseUrl: string; apiKey: string; model: string }

export const modelProviderSchema = z.enum(Object.keys(modelProviders) as [ModelProvider, ...ModelProvider[]]);
import { vectorService } from './space-vector.ts';
export const effortMode = z.enum(effortModes).optional();
export const modelSettingsInput = z.object({
  effortMode,
  provider: modelProviderSchema.optional(), baseUrl: z.string().trim().min(1).max(500).optional(), model: z.string().trim().min(1).max(200),
  apiKey: z.string().trim().min(1).max(4000).optional(), noApiKey: z.boolean().optional(), expectedRevision: z.number().int().nonnegative(),
}).strict();
export const modelDiscoveryInput = modelSettingsInput.omit({ model: true, effortMode: true }).extend({
  refresh: z.boolean().optional(), cachedOnly: z.boolean().optional(),
});
export const modelSettingsSchema = z.object({
  effortMode, effortLevels: z.array(z.enum(manualLevels)).optional(), historyId: z.string().optional(),
  provider: modelProviderSchema, baseUrl: z.string(), model: z.string(), configured: z.boolean(), usesApiKey: z.boolean(), vectorService: z.string().optional(), revision: z.number().int().nonnegative(), configurationWarning: z.string().optional(),
});

export function checkedModelUrl(input: string) {
  let url: URL;
  try { url = new URL(input); }
  catch { throw new AppError('MODEL_CONFIG', '模型地址格式无效。', 422); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) || url.username || url.password || url.search || url.hash) {
    throw new AppError('MODEL_CONFIG', '模型地址需要使用 HTTPS，本机模型可使用回环 HTTP。地址中请勿填写凭据或查询参数。', 422);
  }
  return url.href.replace(/\/+$/, '');
}

export interface ModelCredentials {
  load(): { config: ModelConfig; revision: number } | undefined;
  save(value: { config: ModelConfig; revision: number }): void;
}

type ConfiguredModel = ModelConfig & { provider: ModelProvider };

export class CreationModel {
  readonly catalog = new ModelCatalogStore();
  private revision = 0;
  private config?: ConfiguredModel;
  private credentialError?: AppError;

  constructor(private credentials?: ModelCredentials, initial?: ModelConfig, private fetcher: typeof fetch = fetch) {
    let saved: ReturnType<ModelCredentials['load']>;
    try {
      saved = credentials?.load();
      this.revision = saved?.revision ?? 0;
      const config = saved?.config ?? initial;
      if (config) {
        const provider = config.provider ?? 'custom';
        this.config = { ...config, provider, baseUrl: checkedModelUrl(config.baseUrl) };
      }
    } catch {
      this.credentialError = new AppError('MODEL_CREDENTIALS', '旧模型配置无法使用，请重新填写并保存连接设置。', 503);
    }
  }

  read(): ModelSettings {
    const config = this.config;
    const endpoint = config && modelProviders[config.provider].baseUrl;
    const levels = config && (!endpoint || endpoint === config.baseUrl) ? availableLevels(config,
      this.catalog.read(this.catalog.scope(config, this.revision, config.historyId)),
      this.catalog.blocked(this.selected().identity, config.historyId)) : [];
    return {
      ...(levels.length ? { effortLevels: levels } : {}),
      ...(this.config?.historyId ? { historyId: this.config.historyId } : {}),
      ...(this.config?.effortMode ? { effortMode: this.config.effortMode } : {}),
      provider: this.config?.provider ?? 'custom', baseUrl: this.config?.baseUrl ?? '', model: this.config?.model ?? '',
      ...(vectorService() ? { vectorService: vectorService()!.label } : {}), configured: Boolean(this.config), usesApiKey: Boolean(this.config?.apiKey), revision: this.revision,
      ...(this.credentialError ? { configurationWarning: this.credentialError.message } : {}),
    };
  }

  private connection(input: ModelDiscoveryInput) {
    if (this.revision !== input.expectedRevision) throw new AppError('VERSION_CONFLICT', '模型设置已更新，请重新读取。', 409);
    const provider = input.provider ?? 'custom';
    const presetUrl = modelProviders[provider].baseUrl;
    const baseUrl = checkedModelUrl(presetUrl || input.baseUrl || '');
    if (presetUrl && input.baseUrl && checkedModelUrl(input.baseUrl) !== baseUrl) {
      throw new AppError('MODEL_CONFIG', '官方服务商使用固定地址。自定义地址请选择 OpenAI 兼容。', 422);
    }
    if (input.noApiKey && (provider !== 'custom' || input.apiKey)) throw new AppError('MODEL_CONFIG', '仅自定义服务支持无密钥连接。', 422);

    const sameDestination = provider === this.config?.provider && baseUrl === this.config.baseUrl;
    const apiKey = input.noApiKey ? '' : input.apiKey ?? (sameDestination ? this.config?.apiKey || undefined : undefined);
    if (apiKey === undefined) throw new AppError('MODEL_CONFIG', '首次连接或更换地址、服务商时请填写模型密钥。', 422);
    return { provider, baseUrl, apiKey };
  }

  async discover(input: ModelDiscoveryInput, signal?: AbortSignal) {
    const connection = this.connection(input);
    const scope = this.sameAccount(connection) ? this.catalog.scope(connection, this.revision, this.config?.historyId) : undefined;
    const data = await this.catalog.query(connection, this.fetcher, scope, input, signal);
    if (this.revision !== input.expectedRevision) throw new AppError('VERSION_CONFLICT', '模型设置已更新，请重新读取。', 409);
    return data;
  }

  private sameAccount(connection: Omit<ConfiguredModel, 'model'>) {
    return this.config?.provider === connection.provider && this.config.baseUrl === connection.baseUrl && this.config.apiKey === connection.apiKey;
  }

  update(input: ModelSettingsInput) {
    const connection = this.connection(input);
    if (connection.provider === 'google' && !/^(models\/)?[\w.-]+$/.test(input.model)) throw new AppError('MODEL_CONFIG', 'Gemini 模型名称应填写模型 ID。', 422);
    const same = this.sameAccount(connection);
    const data = same ? this.catalog.read(this.catalog.scope(connection, this.revision, this.config?.historyId)) : undefined;
    const config = { ...connection, model: input.model, historyId: (same && this.config?.historyId) || randomUUID(),
      effortMode: input.effortMode ?? (same && (input.model === this.config?.model || this.config?.effortMode === 'default')
        ? this.config?.effortMode : undefined) };
    const previous = same && this.config?.model === config.model ? this.selected().identity : undefined;
    const keepBlocked = previous && this.catalog.blocked(previous, this.config?.historyId);
    const mode = config.effortMode;
    if (mode && mode !== 'auto' && mode !== 'default' &&
      (!previous || !availableLevels(config, data, Boolean(keepBlocked)).includes(mode))) {
      throw new AppError('MODEL_CONFIG', '当前模型无法使用此推理强度，请重新选择。', 422);
    }
    const revision = this.revision + 1;
    this.credentials?.save({ config, revision });
    if (keepBlocked && previous) this.catalog.block(previous, config.historyId);
    this.catalog.replace(this.catalog.scope(connection, revision, config.historyId), data);
    this.config = config;
    this.credentialError = undefined;
    this.revision = revision;
    return this.read();
  }

  private selected() {
    if (this.credentialError) throw this.credentialError;
    if (!this.config) throw new AppError('MODEL_NOT_CONFIGURED', '请先在协作设置中连接模型。', 503);
    const { provider, baseUrl, model } = this.config;
    const officialAddress = modelProviders[provider].baseUrl;
    if (officialAddress && baseUrl !== officialAddress) throw new AppError('MODEL_CONFIG', '官方服务地址已更新，请重新填写模型密钥。', 422);
    const destination = provider === 'custom' ? [baseUrl, model] : [provider, baseUrl, model];
    const identity = createHash('sha256').update(JSON.stringify(destination)).digest('hex');
    return { identity, config: this.config };
  }

  identify() {
    const { identity, config } = this.selected();
    return { identity, model: config.model, baseUrl: config.baseUrl, revision: this.revision };
  }

  plan(main?: TargetEffort) {
    const { config, identity } = this.selected();
    const data = this.catalog.read(this.catalog.scope(config, this.revision, config.historyId));
    return planEffort(config, data, main, this.catalog.blocked(identity, config.historyId));
  }

  rejectEffort(identity: string) {
    if (this.config && this.selected().identity === identity) this.catalog.block(identity, this.config.historyId);
  }

  adapter(expectedIdentity?: string, plan?: EffortPlan, stage: 'read' | 'main' = 'main'): Model {
    const { identity, config } = this.selected();
    if (expectedIdentity && expectedIdentity !== identity) throw new AppError('MODEL_CHANGED', '模型或服务地址已更换。请恢复原模型设置，或重新发送任务。', 503);
    const effort = selectedEffort(plan, stage);
    if (config.provider === 'anthropic') return nativeModel(new ClaudeAdapter(config, this.fetcher, effort));
    if (config.provider === 'google') {
      const thinking = effort && (plan?.budgets ? { thinkingBudget: plan.budgets[effort] } : { thinkingLevel: effort.toUpperCase() });
      return nativeModel(new GeminiAdapter(config, this.fetcher, thinking));
    }
    return openAIModel(config, this.fetcher, effort);
  }

  async probe(signal?: AbortSignal) {
    const reply = await runTextAgent(this.adapter(), 'Connection check', '', promptText('connection.test','message'), signal);
    if (reply.trim() !== 'OK') throw new AppError('MODEL_PROTOCOL', '连接测试须准确返回 OK，请检查连接测试要求。', 502);
    return { connected: true as const };
  }
}
