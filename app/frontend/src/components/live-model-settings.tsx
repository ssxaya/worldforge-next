import { Download } from 'lucide-react';
import { downloadFile } from '../download.ts';
import { ModelCatalogPicker } from './model-catalog.tsx';
import { EffortSelect } from './effort-select.tsx';
import { forwardRef, useId, useMemo, useState } from 'react';
import { modelProviders, type ModelProvider, type ModelSettings } from '../../../contracts/creation-chat.ts';
import { api } from '../api.ts';
import { useDirtyGuard, type DirtyHandle } from '../hooks/useDirtyGuard.ts';
import { errorText, useWorkspaceRead } from '../workspace-data.ts';
import { ReadStatus } from './live-workspace.tsx';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';
import { Label } from './ui/label.tsx';
import { rememberConfiguredModel } from '../model-history.ts';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.tsx';

export const ModelSettingsPanel = forwardRef<DirtyHandle, { active: boolean; changed(): void }>(function ModelSettingsPanel({ active, changed }, ref) {
  const settings = useWorkspaceRead('model-settings', api.modelSettings, active);
  return <section className="model-connection" aria-label="模型连接表单">
    <ReadStatus {...settings} />
    {settings.data?.configurationWarning && <p role="alert">{settings.data.configurationWarning}</p>}
    {settings.data && <ModelForm active={active} key={settings.data.revision} ref={ref} settings={settings.data} saved={() => { settings.retry(); changed(); }} />}
    <AgentLogDownload />
  </section>;
});

function AgentLogDownload() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  async function download(mode: 'full' | 'summary') {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const log = await api.exportAgentLog(mode);
      const stamp = log.exportedAt.replace(/[:.]/g, '-');
      downloadFile(new Blob([JSON.stringify(log, null, 2)], { type: 'application/json' }),
        'worldforge-agent-' + mode + '-' + stamp + '.json');
      const limited = log.droppedRuns > 0 || log.runs.some(run => run.truncated);
      setNotice('已请求下载，包含 ' + log.tasks.length + ' 条任务和 ' + log.runs.length + ' 次运行。' +
        (limited ? '日志达到容量上限，部分记录已省略。' : ''));
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <section className="model-logs" aria-label="Agent 测试日志">
    <h3>Agent 测试日志</h3>
    <p className="settings-help">本机所有世界 · 最近 100 条任务、200 次运行。重启服务会清空运行详情。</p>
    <div className="preference-row">
      <div>精简日志<small>仅含状态和统计信息</small></div>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void download('summary')}>
        <Download />下载精简日志
      </Button>
    </div>
    <div className="preference-row">
      <div>完整日志<small>含提示词、引用原文、回复和工具调用。分享前请检查内容。</small></div>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void download('full')}>
        <Download />下载完整开发日志
      </Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {(busy || notice) && <p role="status">{busy ? '正在整理日志…' : notice}</p>}
  </section>;
}

const ModelForm = forwardRef<DirtyHandle, { settings: ModelSettings; active: boolean; saved(): void }>(function ModelForm({ settings, saved, active }, ref) {
  const formId = useId();
  const [provider, setProvider] = useState(settings.provider);
  const [customUrl, setCustomUrl] = useState(settings.provider === 'custom' ? settings.baseUrl : '');
  const [model, setModel] = useState(settings.model);
  const [apiKey, setApiKey] = useState('');
  const [editing, setEditing] = useState(false);
  const [effortMode, setEffortMode] = useState(settings.effortMode ?? 'auto');
  const [keyless, setKeyless] = useState(settings.configured && settings.provider === 'custom' && !settings.usesApiKey);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const baseUrl = provider === 'custom' ? customUrl : modelProviders[provider].baseUrl;
  const canReuseKey = settings.usesApiKey && provider === settings.provider && baseUrl.trim().replace(/\/+$/, '') === settings.baseUrl;
  const same = settings.configured && provider === settings.provider && baseUrl.trim().replace(/\/+$/, '') === settings.baseUrl &&
    !apiKey && keyless === !settings.usesApiKey;
  const sameModel = same && model.trim() === settings.model;
  const selection = sameModel || effortMode === 'default' ? effortMode : 'auto';
  const connection = useMemo(() => ({ provider, baseUrl, expectedRevision: settings.revision,
    ...(keyless ? { noApiKey: true } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }),
    [provider, baseUrl, settings.revision, keyless, apiKey]);
  const dirty = effortMode !== (settings.effortMode ?? 'auto') || provider !== settings.provider || baseUrl !== settings.baseUrl || model !== settings.model || Boolean(apiKey)
    || keyless !== (settings.configured && !settings.usesApiKey);
  useDirtyGuard(ref, () => dirty || busy);
  return <form onSubmit={async event => {
    event.preventDefault(); setBusy(true); setNotice(''); setError('');
    try {
      const updated = await api.saveModelSettings({ ...connection, model, effortMode: selection });
      if (settings.configured) rememberConfiguredModel(settings);
      rememberConfiguredModel(updated);
      setApiKey(''); saved();
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }}>
    <div className="preference-row">
      <Label htmlFor={formId + '-provider'}>模型服务商</Label>
      <Select value={provider} disabled={busy} onValueChange={value => {
        const selected = value as ModelProvider;
        setProvider(selected);
        setEditing(false);
        setModel(selected === settings.provider ? settings.model : '');
        setApiKey('');
        setKeyless(selected === 'custom' && settings.provider === 'custom' && settings.configured && !settings.usesApiKey);
      }}>
        <SelectTrigger id={formId + '-provider'} className="settings-control"><SelectValue /></SelectTrigger>
        <SelectContent>{Object.entries(modelProviders).map(([id, item]) => <SelectItem key={id} value={id}>{item.label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
    <div className="preference-row">
      <Label htmlFor={formId + '-url'}>{provider === 'custom' ? '兼容接口地址' : '官方接口地址'}</Label>
      <Input className="settings-control" id={formId + '-url'} required type="url" maxLength={500} placeholder="https://…/v1"
        value={baseUrl} readOnly={provider !== 'custom'} disabled={busy}
        aria-describedby={provider === 'custom' ? formId + '-url-help' : undefined}
        onBlur={() => setEditing(false)} onChange={event => { setEditing(true); setCustomUrl(event.target.value); setApiKey(''); }} />
    </div>
    {provider === 'custom' && <p id={formId + '-url-help'} className="settings-help">可填 Base URL 或完整的 /chat/completions 地址。本机服务可使用回环 HTTP。</p>}
    <div className="preference-row">
      <Label htmlFor={formId + '-model'}>模型名称</Label>
      <Input className="settings-control" id={formId + '-model'} required maxLength={200} placeholder="填写模型 ID" value={model} disabled={busy} onChange={event => setModel(event.target.value)} />
    </div>
    {provider === 'custom' && <div className="preference-row">
      <Label htmlFor={formId + '-keyless'}>不使用 API 密钥</Label>
      <input id={formId + '-keyless'} className="accent-primary" type="checkbox" checked={keyless} disabled={busy}
        onChange={event => { setKeyless(event.target.checked); setApiKey(''); }} />
    </div>}
    {!keyless && <div className="preference-row">
      <Label htmlFor={formId + '-key'}>模型密钥</Label>
      <Input className="settings-control" id={formId + '-key'} type="password" required={!canReuseKey} autoComplete="new-password" maxLength={4000}
        placeholder={canReuseKey ? '••••••••  已保存' : undefined} value={apiKey} disabled={busy}
        onBlur={() => setEditing(false)} onChange={event => { setEditing(true); setApiKey(event.target.value); }} />
    </div>}
    {canReuseKey && !keyless && <p className="settings-help" role="status">密钥已保存。输入新的密钥可替换。</p>}
    {active && !editing && baseUrl.trim() && (keyless || canReuseKey || apiKey.trim()) &&
      <ModelCatalogPicker key={provider + baseUrl + String(keyless)} input={connection} saved={same ? settings : undefined}
        model={model} disabled={busy} choose={setModel} />}
    <EffortSelect label="新任务推理强度" value={selection} disabled={busy}
      levels={sameModel ? settings.effortLevels : undefined} change={setEffortMode} />
    <p className="settings-help">自动模式按任务和模型能力选择强度，可能影响费用和等待时间。</p>
    <div className="preference-row model-save">
      <div>当前连接<small>{settings.configured ? modelProviders[settings.provider].label + ' · ' + settings.model : '尚未配置'}</small></div>
      <div className="model-buttons">
        <Button size="sm" variant="outline" type="button" disabled={busy || dirty || !settings.configured} onClick={async () => {
          setBusy(true); setNotice(''); setError('');
          try { await api.probeModel(); setNotice('连接测试通过。'); } catch (cause) { setError(errorText(cause)); }
          finally { setBusy(false); }
        }}>测试连接</Button>
        <Button size="sm" type="submit" disabled={busy || !dirty}>保存连接设置</Button>
      </div>
    </div>
    <p className="settings-help">蓝图共创需要所选模型支持工具调用。</p>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
  </form>;
});
