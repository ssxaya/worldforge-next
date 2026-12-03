import { forwardRef, useEffect, useRef, useState } from 'react';
import { ChevronRight, FileText, Folder, ListChecks } from 'lucide-react';
import { command, encodeBytes, encodeText, moveResources, resourceChange, resourceText, textResourceKind } from '../../../../client/wiki.ts';
import type { Resource, WorkspaceCommand, WorkspaceState } from '../../../../contracts/workspace.ts';
import { api } from '../../api.ts';
import { useDirtyGuard, type DirtyHandle } from '../../hooks/useDirtyGuard.ts';
import { emptyState, errorText, saveWorkspace, UncertainWorkspaceSave, useWorkspaceRead } from '../workspace-data.ts';
import { pathFor, type SourceSelection } from '../world.ts';
import type { Quote } from './assistant-dock.tsx';
import { ReadStatus } from './live-world.tsx';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible.tsx';
import type { NavigationExpansion } from '../hooks/use-workbench-navigation.ts';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu.tsx';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

type SpaceProps = { worldId: string; active: boolean; revision: number; changed(): void };

export const LiveSpace = forwardRef<DirtyHandle, SpaceProps & { overview: boolean }>(function LiveSpace({ worldId, active, revision, changed, overview }, ref) {
  const files = useWorkspaceRead(worldId, () => api.files(worldId), active, revision);
  const [path, setPath] = useState('资料/笔记.md');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File>();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<WorkspaceCommand>();
  useDirtyGuard(ref, () => busy || Boolean(pending || text || file));
  async function submit() {
    if (!files.data || busy) return;
    setError(''); setNotice(''); setBusy(true);
    try {
      if (file && file.size > 1_000_000) throw new Error('每个文件最多 1 MB。');
      const prepared = pending ?? command({ ...emptyState, revision: files.data.revision }, worldId, [{
        type: 'resource.put', id: crypto.randomUUID(), worldId, path, space: true,
        mime: file?.type || (/\.(md|markdown)$/i.test(path) ? 'text/markdown' : file ? 'application/octet-stream' : 'text/plain'),
        content: file ? encodeBytes(new Uint8Array(await file.arrayBuffer())) : encodeText(text),
      }]);
      setPending(prepared);
      await saveWorkspace(prepared, () => api.files(worldId));
      setPending(undefined); setText(''); setFile(undefined);
      if (input.current) input.current.value = '';
      setNotice('原件已保存到此世界。'); files.retry(); changed();
    } catch (cause) {
      if (!(cause instanceof UncertainWorkspaceSave)) setPending(undefined);
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  return <section className="reading-page live-panel wiki-workbench">
    <header className="reading-header"><h1>{overview ? '空间总览' : '资料'}</h1>
      {overview && <p className="reading-description">查阅资料、引用原稿和查看检查。</p>}</header>
    <ReadStatus {...files} />
    {files.data && <Card className="workspace-section" size="sm">
      {overview && <CardHeader><CardTitle>资料</CardTitle></CardHeader>}
      <CardContent className="asset-list">
        {files.data.files.length === 0 && <p className="panel-empty">这个空间还没有资料。</p>}
        {files.data.files.map(file =>
      <Button key={file.id} asChild variant="ghost" className="asset-row"><a href={pathFor(worldId, 'space', file.id)}>
        <FileText /><span className="min-w-0 flex-1 truncate" title={file.path}>{file.path.split('/').at(-1)}</span>
        <small className="asset-folder max-w-[35%] truncate">{file.path.split('/').slice(0, -1).join('/')}</small><ChevronRight />
      </a></Button>,
        )}
        {overview && <Button asChild variant="ghost" className="asset-row"><a href={pathFor(worldId, 'space', 'files')}><Folder />打开资料目录</a></Button>}
      </CardContent></Card>}
    {overview ? <Card className="workspace-section" size="sm"><CardHeader><CardTitle>检查</CardTitle></CardHeader>
      <CardContent><Button asChild variant="outline" size="sm"><a href={pathFor(worldId, 'space', 'checks')}><ListChecks />查看检查</a></Button></CardContent>
    </Card> : <form className="live-box" onSubmit={event => { event.preventDefault(); void submit(); }}>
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
  </section>;
});

export function FileLinks({ worldId, files, selected, expansion, navigate }: {
  worldId: string; files: Resource[]; selected?: string; expansion: NavigationExpansion; navigate(path: string): void;
}) {
  const folders = new Map<string, Resource[]>();
  for (const file of files) {
    const folder = file.path.split('/').slice(0, -1).join('/');
    folders.set(folder, [...(folders.get(folder) ?? []), file]);
  }
  return <div className="live-directory entry-tree">{[...folders].map(([folder, contents]) => {
    const links = <ul>{contents.map(file => {
      const href = pathFor(worldId, 'space', file.id);
      return <li key={file.id}><a href={href} aria-current={selected === file.id ? 'page' : undefined}
        onClick={event => { event.preventDefault(); navigate(href); }}><FileText /><span title={file.path}>{file.path.split('/').at(-1)}</span></a></li>;
    })}</ul>;
    if (!folder) return <div key={folder}>{links}</div>;
    return <Collapsible key={folder} open={expansion.isOpen('space', 'folder:' + folder, true)}
      onOpenChange={open => expansion.setOpen('space', open, 'folder:' + folder)}>
      <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="asset-folder-toggle">
        <Folder /><span title={folder}>{folder}</span><ChevronRight />
      </Button></CollapsibleTrigger>
      <CollapsibleContent className="asset-folder-contents">{links}</CollapsibleContent>
    </Collapsible>;
  })}</div>;
}

export const LiveFile = forwardRef<DirtyHandle, SpaceProps & { id: string; initialVersion?: number; focus?: SourceSelection; quote(value: Quote): void }>(function LiveFile({ worldId, id, active, revision, changed, quote, initialVersion, focus }, ref) {
  const listing = useWorkspaceRead(worldId, () => api.files(worldId), active, revision);
  const versions = useWorkspaceRead(id, () => api.versions(worldId, id), active, revision);
  const file = listing.data?.files.find(resource => resource.id === id);
  const [selected, setSelected] = useState<number | undefined>(initialVersion);
  const version = selected ?? file?.version;
  const bytes = useWorkspaceRead(version ? id + ':' + version : '', () => api.resourceVersion(worldId, id, version!), active);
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
  if (bytes.data && textKind) {
    try { parsed = resourceText({ ...emptyState, resourceVersions: [bytes.data] }, id, bytes.data.version); }
    catch { /* The original can still be downloaded. */ }
  }
  const highlight = focus && version === initialVersion && parsed !== undefined && focus.end <= parsed.length ? focus : undefined;
  useEffect(() => { if (active && highlight) mark.current?.scrollIntoView({ block: 'nearest' }); }, [active, highlight, raw]);
  function selectedText(): Quote | undefined {
    const range = window.getSelection()?.rangeCount ? window.getSelection()?.getRangeAt(0) : undefined;
    const element = source.current;
    if (!file || !version || !range || !element || range.collapsed || !element.contains(range.startContainer) || !element.contains(range.endContainer)) return;
    const prefix = document.createRange();
    prefix.selectNodeContents(element); prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length;
    const text = range.toString();
    return { worldId, resourceId: id, version, path: file.path, text, start, end: start + text.length };
  }
  function download() {
    if (!bytes.data || !file) return;
    const original = Uint8Array.from(atob(bytes.data.content), character => character.charCodeAt(0));
    const href = URL.createObjectURL(new Blob([original], { type: bytes.data.mime }));
    const link = document.createElement('a');
    link.href = href; link.download = file.path.split('/').at(-1) ?? '原件';
    link.click(); setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
  async function apply(kind: 'move' | 'copy' | 'replace') {
    if (busy || !file || !listing.data) return;
    setBusy(true); setError(''); setNotice('');
    try {
      let action = pending;
      if (!action) {
        if (kind === 'replace') {
          if (!replacement) return;
          if (replacement.size > 1_000_000) throw new Error('每个文件最多 1 MB。');
          const content = encodeBytes(new Uint8Array(await replacement.arrayBuffer()));
          action = { command: command({ ...emptyState, revision: listing.data.revision }, worldId, [resourceChange(file, content, replacement.type || 'application/octet-stream')]), kind };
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
      listing.retry(); versions.retry(); changed();
    } catch (cause) {
      if (!(cause instanceof UncertainWorkspaceSave)) setPending(undefined);
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  return <section className="reading-page live-panel wiki-workbench">
    <header className="reading-header"><h1>{file?.path ?? '资料'}</h1></header>
    <ReadStatus {...listing} /><ReadStatus {...versions} /><ReadStatus {...bytes} />
    {listing.data && !file && <p role="alert">此世界中没有该文件。</p>}
    {file && <>
      <label>内容版本<select aria-label="资料内容版本" value={version} onChange={event => setSelected(Number(event.target.value))}>{versions.data?.versions.map(item => <option key={item.version} value={item.version}>版本 {item.version}</option>)}</select></label>
      <div className="live-actions">
        <button disabled={!bytes.data} onClick={download}>下载原件</button>
        {textKind === 'markdown' && parsed !== undefined && <button onClick={() => setRaw(value => !value)}>{raw ? '阅读预览' : '查看和引用原文'}</button>}
        {bytes.data && <button onClick={() => quote({ worldId, resourceId: id, path: file.path, version: bytes.data!.version, text: '' })}>引用整个文件</button>}
      </div>
      {parsed !== undefined && (raw || textKind === 'text' ?
        <ContextMenu><ContextMenuTrigger asChild><pre className="wiki-source-preview" ref={source} onContextMenuCapture={() => setSelection(selectedText())}>{highlight ? <>{parsed.slice(0, highlight.start)}<mark ref={mark}>{parsed.slice(highlight.start, highlight.end)}</mark>{parsed.slice(highlight.end)}</> : parsed}</pre></ContextMenuTrigger>
          <ContextMenuContent><ContextMenuItem disabled={!selection} onSelect={() => { if (selection) quote(selection); }}>引用所选原文</ContextMenuItem></ContextMenuContent>
        </ContextMenu> : <article className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img']}>{parsed}</ReactMarkdown></article>)}
      {parsed === undefined && bytes.data && <p>此格式保留原件，可下载查看。</p>}
      <div className="live-box">
        <label>目标文件路径<input aria-label="文件目标路径" value={target ?? file.path} disabled={busy || Boolean(pending)} onChange={event => setTarget(event.target.value)} /></label>
        <button disabled={busy || Boolean(pending) || !target || target === file.path} onClick={() => void apply('move')}>移动或改名</button>
        <button disabled={busy || Boolean(pending) || !target || target === file.path} onClick={() => void apply('copy')}>复制文件</button>
        <label>选择新版本<input type="file" ref={replacementInput} disabled={busy || Boolean(pending)} onChange={event => setReplacement(event.target.files?.[0])} /></label>
        <button disabled={busy || Boolean(pending) || !replacement} onClick={() => void apply('replace')}>上传新版本</button>
        {pending && !busy && <button onClick={() => void apply(pending.kind)}>核对并重试原保存</button>}
      </div>
    </>}
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">未保存。{error}</p>}
  </section>;
});
