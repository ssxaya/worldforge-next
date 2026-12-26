import {useLanguage} from '../language.tsx';
import { materialPattern } from '../../../contracts/space-materials.ts';
import { Copy, Download, FileUp, FolderInput, Paperclip } from 'lucide-react';
import { Input } from './ui/input.tsx';
import { SettingsSelect } from './settings-select.tsx';
import { MaterialPicker } from './material-picker.tsx';
import { uploadFiles, originalBlob } from '../space-upload.ts';
import { downloadFile } from '../download.ts';
import { forwardRef, useEffect, useRef, useState } from 'react';
import { command, encodeBytes, encodeText, moveResources, resourceChange, resourceText, textResourceKind } from '../../../client/wiki.ts';
import type { Resource, WorkspaceCommand, WorkspaceState } from '../../../contracts/workspace.ts';
import { api } from '../api.ts';
import { useDirtyGuard, type DirtyHandle } from '../hooks/useDirtyGuard.ts';
import { emptyState, errorText, saveWorkspace, UncertainWorkspaceSave, useWorkspaceRead } from '../workspace-data.ts';
import { type SourceSelection } from '../world.ts';
export type ResourceQuote = { worldId: string; resourceId: string; version: number; path: string; text: string; start?: number; end?: number };
type Quote = ResourceQuote;
import { ReadStatus } from './live-workspace.tsx';
import { Button } from './ui/button.tsx';
import { LiveDirectory } from './live-workspace.tsx';
import { LiveFileReadingPage as FileReadingPage } from './article-view.tsx';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu.tsx';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

type SpaceProps = { worldId: string; active: boolean; revision: number; };

export const LiveSpace = forwardRef<DirtyHandle, SpaceProps & { overview: boolean; worldName: string }>(function LiveSpace({ worldId, active, revision, overview }, ref) {
  const files = useWorkspaceRead(worldId, () => api.files(worldId), active, revision);
  const [path, setPath] = useState('资料/笔记.md');
  const [text, setText] = useState('');
  const [batch, setBatch] = useState<File[]>([]);
  const [file, setFile] = useState<File>();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<WorkspaceCommand>();
  useDirtyGuard(ref, () => busy || Boolean(pending || text || file || batch.length));
  async function submit() {
    if (!files.data || busy) return;
    setError(''); setNotice(''); setBusy(true);
    try {
      if (file && !file.size) throw new Error('不能保存空文件。');
      const many = batch.length > 0;
      const upload = !pending && (many || file && (materialPattern.test(file.name) || file.size > 1_000_000))
        ? await uploadFiles(many ? batch : [file!], worldId, files.data.files, setNotice, many ? undefined : path)
        : undefined;
      if (upload && !upload.changes.length) { setNotice('空间里已有相同原件，已跳过。'); setBatch([]); setFile(undefined); return; }
      const prepared = pending ?? command({ ...emptyState, revision: files.data.revision }, worldId, upload?.changes ?? [{
        type: 'resource.put', id: crypto.randomUUID(), worldId, path, space: true,
        mime: file?.type || (/\.(md|markdown)$/i.test(path) ? 'text/markdown' : file ? 'application/octet-stream' : 'text/plain'),
        content: file ? encodeBytes(new Uint8Array(await file.arrayBuffer())) : encodeText(text),
      }]);
      setPending(prepared);
      await saveWorkspace(prepared, () => api.files(worldId));
      setPending(undefined); setBatch([]); setText(''); setFile(undefined);
      if (input.current) input.current.value = '';
      setNotice('原件已保存到此世界。'); files.retry();
    } catch (cause) {
      if (!(cause instanceof UncertainWorkspaceSave)) setPending(undefined);
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  return <LiveDirectory world={worldId} type="space" rows={(files.data?.files ?? []).map(file => ({
    id: file.id, title: file.path.split('/').at(-1) ?? file.path, group: file.path.split('/').slice(0, -1).join('/'),
  }))}>
    <ReadStatus {...files} />
    <details className="live-box"><summary>批量导入文件或文件夹</summary>
      <MaterialPicker files={batch} change={setBatch} locked={busy || Boolean(pending || file || text)} />
      <Button disabled={busy || !files.data || !batch.length} onClick={() => void submit()}>{pending ? '核对并重试原保存' : '导入空间'}</Button>
    </details>
    {!overview && !batch.length && <form className="live-box" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={busy || Boolean(pending)}>
        <label>保存路径<input aria-label="资料保存路径" required value={path} onChange={event => setPath(event.target.value)} /></label>
        <label>上传文件<input aria-label="上传资料文件" ref={input} type="file" onChange={event => {
          const selected = event.target.files?.[0]; setFile(selected);
          if (selected) { setPath('资料/' + selected.name); setText(''); }
        }} /></label>
        <label>或粘贴文字<textarea aria-label="粘贴资料文字" value={text} onChange={event => {
          setText(event.target.value); setFile(undefined); if (input.current) input.current.value = '';
        }} /></label>
      </fieldset>
      <Button disabled={busy || !files.data || (!file && !text && !pending)}>{pending && !busy ? '核对并重试原保存' : '保存资料'}</Button>
    </form>}
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">未保存。{error}</p>}
  </LiveDirectory>;
});

export const LiveFile = forwardRef<DirtyHandle, SpaceProps & { id: string; initialVersion?: number; focus?: SourceSelection; quote(value: Quote): void }>(function LiveFile({ worldId, id, active, revision, quote, initialVersion, focus }, ref) {
  const listing = useWorkspaceRead(worldId, () => api.files(worldId), active, revision);
  const versions = useWorkspaceRead(id, () => api.versions(worldId, id), active, revision);
  const {t}=useLanguage();
  const current = listing.data?.files.find(resource => resource.id === id);
  const [selected, setSelected] = useState<number | undefined>(initialVersion);
  const version = selected ?? current?.version;
  const bytes = useWorkspaceRead(version ? id + ':' + version : '', () => api.resourceVersion(worldId,id,version!,true), active);
  const historical=!!version && !!listing.data && (!current || version!==current.version);
  const file:Resource|undefined=historical && bytes.data?.path ? {id,worldId,version:bytes.data.version,path:bytes.data.path,space:true} : current;
  const [raw, setRaw] = useState(Boolean(focus));
  const [target, setTarget] = useState<string>();
  const [replacement, setReplacement] = useState<File>();
  const replacementInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ command: WorkspaceCommand; kind: 'move' | 'copy' | 'replace' }>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const source = useRef<HTMLPreElement>(null);
  const mark = useRef<HTMLElement>(null);
  const [selection, setSelection] = useState<Quote>();
  useDirtyGuard(ref, () => busy || Boolean(pending || replacement) || Boolean(target && target !== file?.path));
  let parsed: string | undefined;
  const textKind = file && bytes.data && textResourceKind(file.path, bytes.data.mime);
  const [page, go] = useState({ version: initialVersion, offset: Math.max(0, (focus?.start ?? 0) - 400) });
  const paged = !!(bytes.data?.chunked || file && /\.(docx|pdf)$/i.test(file.path));
  const offset = paged && version === page.version ? page.offset : 0;
  const preview = useWorkspaceRead(paged && version ? id + ':' + version + ':' + offset : '',
    () => api.spaceRead({ worldId, resourceId: id, version: version!, offset, format: 'text' }), active);
  useEffect(()=>{
    if(offset>0 && preview.data && preview.data.total<=24000) go({version,offset:0});
  },[offset,version,preview.data]);
  if (paged) parsed = preview.data?.content;
  else if (bytes.data && textKind) {
    try { parsed = resourceText({ ...emptyState, resourceVersions: [bytes.data] }, id, bytes.data.version); }
    catch { /* The original can still be downloaded. */ }
  }
  const highlight = focus && version === initialVersion && parsed !== undefined && focus.start >= offset && focus.end <= offset + parsed.length ? {start:focus.start-offset,end:focus.end-offset} : undefined;
  useEffect(() => { if (active && highlight) mark.current?.scrollIntoView({ block: 'nearest' }); }, [active, highlight, raw]);
  function selectedText(): Quote | undefined {
    const range = window.getSelection()?.rangeCount ? window.getSelection()?.getRangeAt(0) : undefined;
    const element = source.current;
    if (historical || !file || !version || !range || !element || range.collapsed || !element.contains(range.startContainer) || !element.contains(range.endContainer)) return;
    const prefix = document.createRange();
    prefix.selectNodeContents(element); prefix.setEnd(range.startContainer, range.startOffset);
    const start = offset + prefix.toString().length;
    const text = range.toString();
    return { worldId, resourceId: id, version, path: file.path, text, start, end: start + text.length };
  }
  async function download() {
    if (!bytes.data || !file) return;
    setBusy(true); setError('');
    try {
      const saved = bytes.data;
      const blob = saved.chunked ? await originalBlob(worldId, id, saved.version, saved.mime, saved.chunked)
        : new Blob([Uint8Array.from(atob(saved.content), c => c.charCodeAt(0))], { type: saved.mime });
      downloadFile(blob, file.path.split('/').at(-1) ?? '原件');
    } catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  }
  async function apply(kind: 'move' | 'copy' | 'replace') {
    if (busy || historical || !file || !listing.data) return;
    setBusy(true); setError(''); setNotice('');
    try {
      let action = pending;
      if (!action) {
        if (kind === 'replace') {
          if (!replacement) return;
          if (!replacement.size) throw new Error('不能保存空文件。');
          const changes = materialPattern.test(replacement.name) || replacement.size > 1_000_000 || bytes.data?.chunked
            ? (await uploadFiles([replacement], worldId, [file], setNotice, file.path)).changes
            : [resourceChange(file, encodeBytes(new Uint8Array(await replacement.arrayBuffer())), replacement.type || 'application/octet-stream')];
          if (!changes.length) { setNotice('与当前版本相同。'); return; }
          action = { command: command({ ...emptyState, revision: listing.data.revision }, worldId, changes), kind };
        } else {
          const latest = bytes.data?.version === file.version ? bytes.data : await api.resourceVersion(worldId, id, file.version);
          const state: WorkspaceState = { ...emptyState, revision: listing.data.revision, resources: [file], resourceVersions: [latest] };
          action = { command: moveResources(state, worldId, file.path, target ?? file.path, kind === 'copy', true), kind };
        }
      }
      setPending(action);
      await saveWorkspace(action.command, () => api.files(worldId));
      setPending(undefined); setTarget(undefined);
      if (action.kind === 'replace') {
        setReplacement(undefined); setSelected(undefined);
        if (replacementInput.current) replacementInput.current.value = '';
      }
      setNotice(action.kind === 'replace' ? '新版本已保存，旧版本仍可读取。' : action.kind === 'copy' ? '副本已保存，原件仍保留。' : '文件已移动。');
      listing.retry(); versions.retry();
    } catch (cause) {
      if (!(cause instanceof UncertainWorkspaceSave)) setPending(undefined);
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  const folders = file?.path.split('/');
  return <FileReadingPage title={folders?.at(-1) ?? '资料'} folder={folders?.slice(0, -1).join('/') || undefined}
    format={textKind === 'markdown' ? 'Markdown' : undefined}>
    <ReadStatus {...listing} /><ReadStatus {...versions} /><ReadStatus {...bytes} />
    {historical && file && <p role="status">{t('historicalFile')}</p>}
    {listing.data && !file && !bytes.loading && <p role="alert">此世界中没有该文件。</p>}
    {file && <>
      {paged && <ReadStatus {...preview} />}
      {paged && preview.data && preview.data.total > 24000 && <div className="live-actions">
        <button disabled={!offset} onClick={() => go({ version, offset: Math.max(0,offset-24000) })}>上一段</button>
        <span>{offset+1}–{offset+preview.data.content.length} / {preview.data.total} 字符</span>
        <button disabled={offset+24000 >= preview.data.total} onClick={() => go({ version, offset: offset+24000 })}>下一段</button>
      </div>}
      {parsed !== undefined && (raw || textKind !== 'markdown' ?
        <ContextMenu><ContextMenuTrigger asChild><pre className="wiki-source-preview" ref={source} onContextMenuCapture={() => setSelection(selectedText())}>{highlight ? <>{parsed.slice(0, highlight.start)}<mark ref={mark}>{parsed.slice(highlight.start, highlight.end)}</mark>{parsed.slice(highlight.end)}</> : parsed}</pre></ContextMenuTrigger>
          <ContextMenuContent><ContextMenuItem disabled={historical || !selection} onSelect={() => { if (selection) quote(selection); }}>引用所选原文</ContextMenuItem></ContextMenuContent>
        </ContextMenu> : <div className="rich-text"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img']}>{parsed}</ReactMarkdown></div>)}
      {parsed === undefined && bytes.data && <p>此格式保留原件，可下载查看。</p>}
      <section className="space-file-tools" aria-label="文件操作">
        <div className="file-version">
          <SettingsSelect label="内容版本" accessibleLabel="资料内容版本" value={String(version)}
            options={(versions.data?.versions ?? []).map(item => ({ value: String(item.version), label: '版本 ' + item.version }))}
            disabled={busy || !versions.data} onChange={value => setSelected(Number(value))} />
          <Button size="sm" variant="outline" disabled={busy || !bytes.data} onClick={download}><Download />下载原件</Button>
        </div>
        <div className="file-buttons">
          {textKind === 'markdown' && parsed !== undefined && <Button size="sm" variant="ghost" onClick={() => setRaw(value => !value)}>{raw ? '阅读预览' : '查看和引用原文'}</Button>}
          {!historical && bytes.data && <Button size="sm" variant="outline" onClick={() => quote({ worldId, resourceId: id, path: file.path, version: bytes.data!.version, text: '' })}><Paperclip />引用整个文件</Button>}
        </div>
        {!historical && <><div className="file-destination">
          <label>目标文件路径
            <Input aria-label="文件目标路径" value={target ?? file.path} disabled={busy || Boolean(pending)} onChange={event => setTarget(event.target.value)} />
          </label>
          <div className="file-buttons">
            <Button variant="outline" size="sm" disabled={busy || Boolean(pending) || !target || target === file.path} onClick={() => void apply('copy')}><Copy />复制文件</Button>
            <Button variant="outline" size="sm" disabled={busy || Boolean(pending) || !target || target === file.path} onClick={() => void apply('move')}><FolderInput />移动或改名</Button>
          </div>
        </div>
        <div className="file-upload-row">
          <input aria-label="选择新版本" hidden type="file" ref={replacementInput} disabled={busy || Boolean(pending)} onChange={event => setReplacement(event.target.files?.[0])} />
          <Button variant="outline" size="sm" disabled={busy || Boolean(pending)} onClick={() => replacementInput.current?.click()}><FileUp />选择新版本</Button>
          <span title={replacement?.name}>{replacement?.name}</span>
          <Button size="sm" disabled={busy || Boolean(pending) || !replacement} onClick={() => void apply('replace')}>上传新版本</Button>
        </div>
        {pending && !busy && <Button onClick={() => void apply(pending.kind)}>核对并重试原保存</Button>}</>}
      </section>
    </>}
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">未保存。{error}</p>}
  </FileReadingPage>;
});
