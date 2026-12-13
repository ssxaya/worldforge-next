import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { ModelCatalog, ModelProvider } from '../../contracts/creation-chat.ts';
import { AppError } from '../core/errors.ts';

type Connection = { provider: ModelProvider; baseUrl: string; apiKey: string };
const level = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const label = z.string().trim().min(1).max(200).regex(/^[^\p{Cc}\p{Cf}]+$/u);
export const catalogSchema = z.object({
  models: z.array(z.object({ id: label, name: label.optional(), generation: z.enum(['supported', 'unknown']),
    levels: z.array(level).max(7).optional() })).max(5000),
  fetchedAt: z.number().int().nonnegative(), stale: z.boolean(), warning: z.string().optional(),
});
const diskSchema = z.object({ scope: z.string(), data: catalogSchema.omit({ warning: true }) });
const pageSchema = z.object({
  data: z.array(z.unknown()).optional(), models: z.array(z.unknown()).optional(),
  has_more: z.boolean().optional(), last_id: z.string().nullish(), nextPageToken: z.string().optional(),
});
const itemSchema = z.object({
  id: z.string().optional(), name: z.string().optional(), displayName: z.string().optional(), display_name: z.string().optional(),
  supportedGenerationMethods: z.array(z.string()).optional(), thinking: z.boolean().optional(),
  effort: z.object({ supported_levels: z.array(z.string()).optional() }).nullish(),
  capabilities: z.object({ effort: z.record(z.string(), z.unknown()).nullish() }).nullish(),
});
const invalid = () => new AppError('MODEL_CATALOG', '型号列表不可用，可手动填写模型 ID。', 502);
const ttl = 86400000;

async function fetchModels({ provider, baseUrl, apiKey }: Connection, fetcher: typeof fetch, signal: AbortSignal): Promise<ModelCatalog> {
  const google = provider === 'google';
  const claude = provider === 'anthropic';
  const url = new URL(baseUrl.replace(/\/chat\/completions$/, '') + '/models');
  const headers = new Headers({ Accept: 'application/json' });
  if (google) headers.set('x-goog-api-key', apiKey);
  else if (claude) { headers.set('x-api-key', apiKey); headers.set('anthropic-version', '2023-06-01'); }
  else if (apiKey) headers.set('Authorization', 'Bearer ' + apiKey);
  const models = new Map<string, ModelCatalog['models'][number]>();
  const seen = new Set<string>();
  let remaining = 4 * 1024 * 1024;
  for (let i = 0; i < 25; i++) {
    const response = await fetcher(url.href, { headers, signal, redirect: 'error' });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      if ([401, 403].includes(response.status)) throw new AppError('MODEL_CATALOG_AUTH', '无法读取型号，请检查密钥或权限。', 403);
      if (response.status === 429) throw new AppError('MODEL_CATALOG_BUSY', '读取型号过于频繁，请稍后刷新。', 429);
      throw invalid();
    }
    const chunks: Uint8Array[] = [];
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      remaining -= value.length;
      if (remaining < 0) { await reader.cancel(); throw invalid(); }
      chunks.push(value);
    }
    const page = pageSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const items = google ? page.models : page.data;
    if (!items) throw invalid();
    for (const raw of items) {
      const item = itemSchema.parse(raw);
      const id = label.parse(google ? item.name?.replace(/^models\//, '') : item.id);
      const name = label.safeParse(item.displayName ?? item.display_name ?? item.name);
      const safe = (value: string) => !apiKey || !value.includes(apiKey);
      if (!safe(id) || models.has(id)) continue;
      if (google && (!/^[\w.-]+$/.test(id) || item.supportedGenerationMethods && !item.supportedGenerationMethods.includes('generateContent'))) continue;
      if (/^(?:text-embedding-|dall-e-|gpt-image-|whisper-|tts-|omni-moderation-)/i.test(id)) continue;
      const effort = item.capabilities?.effort;
      let levels: string[] | undefined;
      if (provider === 'deepseek' && item.effort?.supported_levels) {
        levels = level.options.filter(value => item.effort!.supported_levels!.includes(value));
      } else if (claude && effort) {
        levels = level.options.filter(value => effort.supported === true && z.object({ supported: z.literal(true) }).safeParse(effort[value]).success);
      } else if (google && item.thinking === false) levels = [];
      models.set(id, { id, ...(name.success && safe(name.data) && name.data !== id ? { name: name.data } : {}),
        generation: (google && item.supportedGenerationMethods) || claude ? 'supported' : 'unknown', ...(levels ? { levels } : {}) });
      if (models.size > 5000) throw invalid();
    }
    const next = google ? page.nextPageToken : page.has_more ? page.last_id : undefined;
    if (!next && !page.has_more) return { models: [...models.values()], fetchedAt: Date.now(), stale: false };
    if (!next || !items.length || next.length > 1024 || seen.has(next) || (apiKey && next.includes(apiKey))) throw invalid();
    seen.add(next);
    url.searchParams.set(google ? 'pageToken' : claude ? 'after_id' : 'after', next);
  }
  throw invalid();
}

export class ModelCatalogStore {
  private file?: string;
  private saved?: z.infer<typeof diskSchema>;
  private pending = new Map<string, Promise<ModelCatalog>>();
  private generation = 0;
  private denied = new Set<string>();
  private deniedFile?: string;

  blocked(identity: string, account = 'legacy') {
    return this.denied.has(account + '/' + identity);
  }

  block(identity: string, account = 'legacy') {
    this.denied.add(account + '/' + identity);
    if (this.denied.size > 256) this.denied.delete(this.denied.values().next().value!);
    if (!this.deniedFile) return;
    try { writeFileSync(this.deniedFile, JSON.stringify([...this.denied]), { mode: 0o600 }); }
    catch { /* The in-memory restriction still applies. */ }
  }

  attach(directory: string) {
    this.deniedFile = join(directory, 'model-effort-rejections.json');
    try {
      const rows = z.array(z.string().max(128)).max(256).parse(JSON.parse(readFileSync(this.deniedFile, 'utf8')));
      this.denied = new Set(rows);
    } catch { /* No saved compatibility restrictions. */ }
    this.file = join(directory, 'model-capabilities-cache.json');
    try {
      if (statSync(this.file).size <= 8 * 1024 * 1024) this.saved = diskSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch { /* Missing or damaged cache can be rebuilt. */ }
  }

  scope(connection: Connection, revision: number, historyId?: string) {
    return createHash('sha256').update(JSON.stringify([connection.provider, connection.baseUrl, revision, historyId])).digest('hex');
  }

  read(scope: string): ModelCatalog | undefined {
    if (this.saved?.scope !== scope) return;
    const age = Date.now() - this.saved.data.fetchedAt;
    return { ...this.saved.data, stale: age < 0 || age >= ttl };
  }

  replace(scope: string, data?: ModelCatalog) {
    this.generation++;
    this.saved = data ? { scope, data: catalogSchema.omit({ warning: true }).parse(data) } : undefined;
    if (!this.file) return;
    const tmp = this.file + '.' + randomUUID();
    try {
      if (!this.saved) { rmSync(this.file, { force: true }); return; }
      writeFileSync(tmp, JSON.stringify(this.saved), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, this.file);
    } catch {
      try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
    }
  }

  async query(connection: Connection, fetcher: typeof fetch, scope: string | undefined,
    options: { refresh?: boolean; cachedOnly?: boolean }, signal?: AbortSignal): Promise<ModelCatalog> {
    const cached = scope ? this.read(scope) : undefined;
    if (options.cachedOnly) return cached ?? { models: [], fetchedAt: 0, stale: true };
    if (cached && !options.refresh && !cached.stale) return cached;
    const epoch = this.generation;
    const key = scope ?? randomUUID();
    let work = this.pending.get(key);
    if (!work) {
      const timeout = AbortSignal.timeout(12000);
      // A saved connection can have several subscribers. Only drafts belong to a single caller.
      const cancel = signal && !scope ? AbortSignal.any([signal, timeout]) : timeout;
      work = fetchModels(connection, fetcher, cancel).then(data => {
        if (scope && epoch === this.generation) this.replace(scope, data);
        return data;
      }).catch(error => {
        if (error instanceof AppError && error.code === 'MODEL_CATALOG_AUTH') {
          if (scope && epoch === this.generation) this.replace(scope);
          throw error;
        }
        const failure = error instanceof AppError ? error : invalid();
        if (cached) return { ...cached, warning: failure.message };
        throw failure;
      }).finally(() => this.pending.delete(key));
      this.pending.set(key, work);
    }
    return work;
  }
}
