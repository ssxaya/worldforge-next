import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.ts';
import { modelProviders, type ModelProvider, type ModelSettings, type ModelSettingsInput } from '../../contracts/creation-chat.ts';
import type { Model } from '@openai/agents-core';
import { nativeModel } from './native-model.ts';
import { runTextAgent } from './agent-runtime.ts';
import { openAIModel } from './openai-model.ts';
import { ClaudeAdapter } from './claude-adapter.ts';
import { GeminiAdapter } from './gemini-adapter.ts';

export interface ModelConfig { provider?: ModelProvider; baseUrl: string; apiKey: string; model: string }

export const modelProviderSchema = z.enum(Object.keys(modelProviders) as [ModelProvider, ...ModelProvider[]]);
import { vectorService } from './space-vector.ts';
export const modelSettingsInput = z.object({
  provider: modelProviderSchema.optional(), baseUrl: z.string().trim().min(1).max(500).optional(), model: z.string().trim().min(1).max(200),
  apiKey: z.string().trim().min(1).max(4000).optional(), noApiKey: z.boolean().optional(), expectedRevision: z.number().int().nonnegative(),
}).strict();
export const modelSettingsSchema = z.object({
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
    return {
      provider: this.config?.provider ?? 'custom', baseUrl: this.config?.baseUrl ?? '', model: this.config?.model ?? '',
      ...(vectorService() ? { vectorService: vectorService()!.label } : {}), configured: Boolean(this.config), usesApiKey: Boolean(this.config?.apiKey), revision: this.revision,
      ...(this.credentialError ? { configurationWarning: this.credentialError.message } : {}),
    };
  }

  update(input: ModelSettingsInput) {
    if (this.revision !== input.expectedRevision) throw new AppError('VERSION_CONFLICT', '模型设置已更新，请重新读取。', 409);
    const provider = input.provider ?? 'custom';
    const presetUrl = modelProviders[provider].baseUrl;
    const baseUrl = checkedModelUrl(presetUrl || input.baseUrl || '');
    if (presetUrl && input.baseUrl && checkedModelUrl(input.baseUrl) !== baseUrl) {
      throw new AppError('MODEL_CONFIG', '官方服务商使用固定地址。自定义地址请选择 OpenAI 兼容。', 422);
    }
    if (input.noApiKey && (provider !== 'custom' || input.apiKey)) throw new AppError('MODEL_CONFIG', '仅自定义服务支持无密钥连接。', 422);
    if (provider === 'google' && !/^(models\/)?[\w.-]+$/.test(input.model)) throw new AppError('MODEL_CONFIG', 'Gemini 模型名称应填写模型 ID。', 422);
    const sameDestination = provider === this.config?.provider && baseUrl === this.config.baseUrl;
    const apiKey = input.noApiKey ? '' : input.apiKey ?? (sameDestination ? this.config?.apiKey || undefined : undefined);
    if (apiKey === undefined) throw new AppError('MODEL_CONFIG', '首次连接或更换地址、服务商时请填写模型密钥。', 422);
    const config = { provider, baseUrl, model: input.model, apiKey };
    const revision = this.revision + 1;
    this.credentials?.save({ config, revision });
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

  adapter(expectedIdentity?: string): Model {
    const { identity, config } = this.selected();
    if (expectedIdentity && expectedIdentity !== identity) throw new AppError('MODEL_CHANGED', '模型或服务地址已更换。请恢复原模型设置，或重新发送任务。', 503);
    if (config.provider === 'anthropic') return nativeModel(new ClaudeAdapter(config, this.fetcher));
    if (config.provider === 'google') return nativeModel(new GeminiAdapter(config, this.fetcher));
    return openAIModel(config, this.fetcher);
  }

  async probe(signal?: AbortSignal) {
    const reply = await runTextAgent(this.adapter(), 'Connection check', '', '请只回复 OK。', signal);
    if (!reply.trim()) throw new AppError('MODEL_PROTOCOL', '模型已响应，但没有返回可用的对话文本。', 502);
    return { connected: true as const };
  }
}
