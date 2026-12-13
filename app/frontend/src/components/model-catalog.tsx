import { useEffect, useId, useState } from 'react';
import type { ModelCatalog, ModelDiscoveryInput, ModelSettings } from '../../../contracts/creation-chat.ts';
import { api } from '../api.ts';
import { configuredModels } from '../model-history.ts';
import { errorText } from '../workspace-data.ts';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';
import { Label } from './ui/label.tsx';

export function ModelCatalogPicker({ input, saved, model, disabled, choose }: {
  input: ModelDiscoveryInput; saved?: ModelSettings; model: string; disabled: boolean; choose(id: string): void;
}) {
  const id = useId();
  const [filter, setFilter] = useState('');
  const [data, setData] = useState<ModelCatalog>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      setLoading(true);
      setError('');
      try {
        if (saved && !refresh) {
          const cached = await api.modelCatalog({ ...input, cachedOnly: true }, signal);
          if (signal.aborted) return;
          if (cached.fetchedAt) setData(cached);
          if (!cached.stale) return;
        }
        const result = await api.modelCatalog({ ...input, refresh: Boolean(refresh) }, signal);
        if (!signal.aborted) setData(result);
      } catch (cause) {
        if (signal.aborted) return;
        if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'MODEL_CATALOG_AUTH') setData(undefined);
        setError(errorText(cause));
      } finally { if (!signal.aborted) setLoading(false); }
    }
    void load();
    return () => controller.abort();
  }, [input, saved, refresh]);

  const query = filter.trim().toLowerCase();
  const matches = data?.models.filter(item => (item.id + ' ' + (item.name ?? '')).toLowerCase().includes(query)) ?? [];
  const history = saved && !error ? configuredModels(saved).filter(item =>
    item !== model && item.toLowerCase().includes(query) && !data?.models.some(row => row.id === item)) : [];
  return <div className="model-catalog">
    <div className="settings-actions">
      <Button type="button" variant="outline" size="sm" disabled={disabled || loading}
        onClick={() => setRefresh(n => n + 1)}>刷新型号</Button>
      <span aria-live="polite">{loading ? '正在获取型号…' : data?.models.length ? '可选型号 ' + data.models.length : '可手动填写模型 ID'}</span>
    </div>
    {(error || data?.warning) && <p role="status">{error || data?.warning} 仍可手动填写。</p>}
    {!!data?.fetchedAt && <small>{data.stale ? '上次获取' : '更新于'} {new Date(data.fetchedAt).toLocaleString()}</small>}
    {(!!data?.models.length || history.length > 0) && <details>
      <summary>查找并选择型号</summary>
      <Label htmlFor={id}>搜索型号</Label>
      <Input id={id} type="search" value={filter} disabled={disabled} onChange={event => setFilter(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} />
      <div className="model-catalog-options">
        {matches.slice(0, 50).map(item => <Button type="button" variant={model === item.id ? 'secondary' : 'ghost'} key={item.id}
          disabled={disabled} aria-pressed={model === item.id} onClick={() => choose(item.id)}>
          {item.id}{item.name && ' · ' + item.name}{item.generation === 'unknown' && ' · 待验证'}
        </Button>)}
        {matches.length > 50 && <p>仅显示前 50 项，请缩小搜索范围。</p>}
        {!!history.length && <small>最近使用 · 未在本次列表中找到</small>}
        {history.map(item => <Button type="button" key={item} variant="ghost" disabled={disabled} onClick={() => choose(item)}>{item}</Button>)}
        {!matches.length && !history.length && <p>未找到匹配项，可手动填写。</p>}
      </div>
    </details>}
  </div>;
}
