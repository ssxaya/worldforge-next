import { forwardRef, useState } from 'react';
import { modelProviders, type ModelProvider, type ModelSettings } from '../../../../contracts/creation-chat.ts';
import { api } from '../../api.ts';
import { useDirtyGuard, type DirtyHandle } from '../../hooks/useDirtyGuard.ts';
import { errorText, useWorkspaceRead } from '../workspace-data.ts';
import { ReadStatus } from './live-world.tsx';

export const ModelSettingsPanel = forwardRef<DirtyHandle, { active: boolean; changed(): void }>(function ModelSettingsPanel({ active, changed }, ref) {
  const settings = useWorkspaceRead('model-settings', api.modelSettings, active);
  return <section className="live-box" aria-label="模型连接">
    <h2>模型连接</h2>
    <ReadStatus {...settings} />
    {settings.data?.configurationWarning && <p role="alert">{settings.data.configurationWarning}</p>}
    {settings.data && <ModelForm key={settings.data.revision} ref={ref} settings={settings.data} saved={() => { settings.retry(); changed(); }} />}
  </section>;
});

const ModelForm = forwardRef<DirtyHandle, { settings: ModelSettings; saved(): void }>(function ModelForm({ settings, saved }, ref) {
  const [provider, setProvider] = useState(settings.provider);
  const [customUrl, setCustomUrl] = useState(settings.provider === 'custom' ? settings.baseUrl : '');
  const [model, setModel] = useState(settings.model);
  const [apiKey, setApiKey] = useState('');
  const [keyless, setKeyless] = useState(settings.configured && settings.provider === 'custom' && !settings.usesApiKey);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const baseUrl = provider === 'custom' ? customUrl : modelProviders[provider].baseUrl;
  const canReuseKey = settings.usesApiKey && provider === settings.provider && baseUrl.trim().replace(/\/+$/, '') === settings.baseUrl;
  const dirty = provider !== settings.provider || baseUrl !== settings.baseUrl || model !== settings.model || Boolean(apiKey)
    || keyless !== (settings.configured && !settings.usesApiKey);
  useDirtyGuard(ref, () => dirty || busy);
  return <form className="grid gap-3" onSubmit={async event => {
    event.preventDefault(); setBusy(true); setNotice(''); setError('');
    try {
      await api.saveModelSettings({ provider, ...(provider === 'custom' ? { baseUrl } : {}), model, ...(keyless ? { noApiKey: true } : apiKey.trim() ? { apiKey } : {}), expectedRevision: settings.revision });
      setApiKey(''); saved();
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }}>
    <p>模型由本机服务连接。密钥提交后不会显示在页面里。</p>
    <label>模型服务商<select value={provider} disabled={busy} onChange={event => {
      const selected = event.target.value as ModelProvider;
      setProvider(selected);
      setModel(selected === settings.provider ? settings.model : '');
      setApiKey('');
      setKeyless(selected === 'custom' && settings.provider === 'custom' && settings.configured && !settings.usesApiKey);
    }}>{Object.entries(modelProviders).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}</select></label>
    <label>{provider === 'custom' ? '兼容接口地址' : '官方接口地址'}<input required type="url" maxLength={500}
      placeholder="https://…/v1" value={baseUrl} readOnly={provider !== 'custom'} disabled={busy}
      onChange={event => { setCustomUrl(event.target.value); setApiKey(''); }} /></label>
    {provider === 'custom' && <p className="wiki-note">可填 Base URL 或完整的 /chat/completions 地址。本机服务可使用回环 HTTP。</p>}
    <label>模型名称<input required maxLength={200} placeholder="填写服务商提供的模型 ID" value={model} disabled={busy} onChange={event => setModel(event.target.value)} /></label>
    {provider === 'custom' && <label><input type="checkbox" checked={keyless} disabled={busy} onChange={event => { setKeyless(event.target.checked); setApiKey(''); }} /> 不使用 API 密钥</label>}
    {!keyless && <label>模型密钥<input type="password" required={!canReuseKey} autoComplete="new-password" maxLength={4000} placeholder={canReuseKey ? '留空沿用该服务地址的密钥' : undefined} value={apiKey} disabled={busy} onChange={event => setApiKey(event.target.value)} /></label>}
    <div className="live-actions">
      <button disabled={busy || !dirty}>保存连接设置</button>
      <button type="button" disabled={busy || dirty || !settings.configured} onClick={async () => {
        setBusy(true); setNotice(''); setError('');
        try { await api.probeModel(); setNotice('连接测试通过。'); } catch (cause) { setError(errorText(cause)); }
        finally { setBusy(false); }
      }}>测试连接</button>
      {settings.configured && <span>已配置 {modelProviders[settings.provider].label} · {settings.model}</span>}
    </div>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
  </form>;
});
