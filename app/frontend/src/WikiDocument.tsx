import { forwardRef, lazy, Suspense, useImperativeHandle, useRef, useState } from 'react';
import type { ContentObject, ResourceVersion, WorkspaceState } from '../../contracts/workspace.ts';
import { bodyRefs, resourceText, textResourceKind, titleOf, type BodyDraft } from '../../client/wiki.ts';
import { ArticleNavigation } from './components/article-navigation.tsx';
import type { EditorHandle } from './MarkdownEditor.tsx';
import { WikiMarkdown, type OpenEntry } from './WikiMarkdown.tsx';
import type { DirtyHandle } from './hooks/useDirtyGuard.ts';
import { useWorkspaceRead } from './workspace-data.ts';
import { Button } from './components/ui/button.tsx';
import { Textarea } from './components/ui/textarea.tsx';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './components/ui/context-menu.tsx';
import type { Quote } from './hooks/use-creation-chat.ts';
export interface DocumentHandle extends DirtyHandle { collect(): BodyDraft[]; flush(): void }
const MarkdownEditor = lazy(() => import('./MarkdownEditor.tsx').then(module => ({ default: module.MarkdownEditor })));
const bodyKey = (ref: ReturnType<typeof bodyRefs>[number]) => `${ref.fieldId}:${ref.resource}:${ref.version}`;

function selectedSource(root: HTMLElement, source: string) {
  const selection = window.getSelection();
  if (selection?.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return;
  const boundary = (node: Node, offset: number, end: boolean) => {
    if (node.nodeType !== Node.TEXT_NODE) {
      const child = node.childNodes[offset - Number(end)];
      if (!child) return;
      node = child;
      while (node.firstChild) node = end ? node.lastChild! : node.firstChild;
      offset = end ? node.textContent?.length ?? 0 : 0;
    }
    const start = Number(node.parentElement?.dataset.wikiOffset);
    const value = node.textContent;
    if (value && Number.isInteger(start) && source.startsWith(value, start)) return start + offset;
  };
  const start = boundary(range.startContainer, range.startOffset, false);
  const end = boundary(range.endContainer, range.endOffset, true);
  if (start !== undefined && end !== undefined && start < end) return { start, end, text: source.slice(start, end) };
}

export const WikiDocument = forwardRef<DocumentHandle, { object: ContentObject; state: WorkspaceState; editing: boolean; workbench?: boolean; active?: boolean; onEdit(): void; onOpen: OpenEntry; quote?(item: Quote): void; loadVersion?(state: WorkspaceState, id: string, version: number): Promise<ResourceVersion> }>(function WikiDocument({ object, state, editing, workbench, active: visible, onEdit, onOpen, loadVersion, quote }, ref) {
  const refs = bodyRefs(state, object);
  const [selected, setSelected] = useState(refs[0] ? bodyKey(refs[0]) : 'new');
  const drafts = useRef(new Map<string, BodyDraft & { original: string }>());
  const chosen = refs.find(r => bodyKey(r) === selected) ?? refs[0];
  const active = chosen ? bodyKey(chosen) : 'new';
  const loaded = useWorkspaceRead(loadVersion && chosen ? chosen.resource + ':' + chosen.version : '', () => loadVersion!(state, chosen!.resource, chosen!.version));
  const [, update] = useState(0), [generation, setGeneration] = useState(0), [linkId, setLinkId] = useState('');
  const [mode, setMode] = useState<'read' | 'edit' | 'source'>('read');
  const editor = useRef<EditorHandle>(null);
  const [selection, setSelection] = useState<Quote>();
  let readError = '', original = '', sourceHash: string | undefined;
  try {
    if (chosen) {
      if (loaded.loading) throw new Error('正在读取正文…');
      if (loaded.error) throw new Error(loaded.error);
      const resource = state.resources.find(r => r.id === chosen.resource), version = loadVersion ? loaded.data : state.resourceVersions.find(v => v.id === chosen.resource && v.version === chosen.version);
      if (!resource || !version || !textResourceKind(resource.path, version.mime)) throw new Error('该正文不是本阶段可编辑的文字格式，原件和引用仍保留。');
      original = resourceText({ ...state, resourceVersions: [version] }, chosen.resource, chosen.version);
      sourceHash = version.hash;
    }
  } catch (e) { readError = (e as Error).message; }
  const text = drafts.current.get(active)?.text ?? original;
  const store = (next: string) => {
    const old = drafts.current.get(active);
    drafts.current.set(active, { text: next, original: old?.original ?? original, fieldId: chosen?.fieldId, resourceId: chosen?.resource, sourceVersion: chosen?.version, sourceHash }); update(n => n + 1);
  };
  const flush = () => { if (!readError && editing && mode === 'edit' && editor.current?.hasUnreportedChanges()) store(editor.current.read()); };
  useImperativeHandle(ref, () => ({
    dirty: () => [...drafts.current.values()].some(d => d.text !== d.original) || Boolean(editor.current?.hasUnreportedChanges()),
    collect: () => { flush(); return [...drafts.current.values()].filter(d => d.text !== d.original).map(({ original: _o, ...draft }) => draft); },
    flush,
  }));
  const changeMode = (next: typeof mode) => { flush(); if (next !== 'read') onEdit(); setMode(next); };
  const markdown = <WikiMarkdown text={text} state={state} onOpen={onOpen} unstyled />;
  if (workbench && !editing) return <section className="workbench-entry-body" aria-label="条目正文">
    {refs.length > 1 && <label className="entry-resource">正文资源<select aria-label="选择正文资源" value={active} onChange={event => setSelected(event.target.value)}>
      {refs.map(ref => <option key={bodyKey(ref)} value={bodyKey(ref)}>{ref.fieldName} · v{ref.version}</option>)}
    </select></label>}
    {readError ? <p role={loaded.loading ? 'status' : 'alert'}>{readError}{loaded.error && <Button className="ml-2" size="sm" variant="outline" onClick={loaded.retry}>重新读取正文</Button>}</p>
      : text.trim() ? <ArticleNavigation identity={JSON.stringify([object.worldId,object.id,active])} active={!!visible}>
        {quote && chosen ? <ContextMenu><ContextMenuTrigger asChild className="select-text"><div onContextMenuCapture={event => {
        const selected = selectedSource(event.currentTarget, original);
        const resource = state.resources.find(item => item.id === chosen.resource && item.worldId === object.worldId);
        setSelection(resource && selected && text === original ? { worldId: object.worldId, entryId: object.id, resourceId: chosen.resource,
            version: chosen.version, path: resource.path, ...selected } : undefined);
      }}>{markdown}</div></ContextMenuTrigger><ContextMenuContent>
        <ContextMenuItem disabled={!selection} onSelect={() => { if (selection) quote(selection); }}>{selection ? '引用所选原文' : '请选择能对应源码的正文文字'}</ContextMenuItem>
      </ContextMenuContent></ContextMenu> : markdown}</ArticleNavigation> : <div className="wiki-write"><Button size="sm" variant="outline" onClick={onEdit}>撰写正文</Button></div>}
  </section>;
  return <section className="wiki-document" aria-label="条目正文">
    <div className="wiki-document-toolbar">
      <h3>正文</h3>
      <div className="wiki-editor-modes" role="group" aria-label="正文显示方式">
        <Button size="sm" variant="ghost" aria-pressed={mode === 'read' || !editing} onClick={() => changeMode('read')}>阅读正文</Button>
        <Button size="sm" variant="ghost" aria-pressed={editing && mode === 'edit'} disabled={Boolean(readError)} onClick={() => changeMode('edit')}>编辑正文</Button>
        <Button size="sm" variant="ghost" aria-pressed={editing && mode === 'source'} disabled={Boolean(readError)} onClick={() => changeMode('source')}>正文源码</Button>
      </div>
    </div>
    {loaded.error && <Button size="sm" variant="outline" onClick={loaded.retry}>重新读取正文</Button>}
    {refs.length > 1 && <label className="wiki-control">正文资源<select aria-label="选择正文资源" value={active} onChange={e => { flush(); setSelected(e.target.value); if (loadVersion) setMode('read'); setGeneration(n => n + 1); }}>{refs.map(r => <option key={bodyKey(r)} value={bodyKey(r)}>{r.fieldName} · {r.resource.slice(0, 8)} · v{r.version}</option>)}</select></label>}
    {readError && <p className="inline-error" role={loaded.loading ? 'status' : 'alert'}>{readError}</p>}
    {!readError && editing && mode !== 'read' && <div className="wiki-action-row"><select aria-label="插入双链目标" value={linkId} onChange={e => setLinkId(e.target.value)}><option value="">选择已有条目</option>{state.objects.filter(o => o.id !== object.id).map(o => <option key={o.id} value={o.id}>{titleOf(state, o)}</option>)}</select><Button size="sm" variant="outline" disabled={!linkId} onClick={() => {
      const current = mode === 'edit' ? editor.current?.read() ?? text : text, target = state.objects.find(o => o.id === linkId);
      if (!target) return;
      store(current + `\n[[${target.id}|${titleOf(state, target).replace(/[\[\]|\n]/g, '')}]]`); setGeneration(n => n + 1);
    }}>插入条目引用</Button></div>}
    {!readError && (!editing || mode === 'read' ? <div className="wiki-paper">
      {text.trim() ? <div className="rich-text"><WikiMarkdown text={text} state={state} onOpen={onOpen} unstyled /></div> : <p className="wiki-note">还没有正文。可用「编辑正文」或「正文源码」开始撰写。</p>}
    </div> : mode === 'source' ? <Textarea className="source-editor" spellCheck={false} aria-label="条目Markdown源码" value={text} onChange={e => store(e.target.value)} /> :
      <div className="wiki-paper wiki-paper-editable"><Suspense fallback={<p role="status">正在打开编辑器…</p>}>
        <MarkdownEditor key={`${active}:${generation}`} ref={editor} value={text} onChange={store} />
      </Suspense></div>)}
  </section>;
});
