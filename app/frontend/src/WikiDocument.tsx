import { forwardRef, lazy, Suspense, useImperativeHandle, useRef, useState } from 'react';
import type { ContentObject, ResourceVersion, WorkspaceState } from '../../contracts/workspace.ts';
import { bodyRefs, resourceText, textResourceKind, titleOf, type BodyDraft } from '../../client/wiki.ts';
import type { EditorHandle } from './MarkdownEditor.tsx';
import { WikiMarkdown, type OpenEntry } from './WikiMarkdown.tsx';
import type { DirtyHandle } from './hooks/useDirtyGuard.ts';
import { useWorkspaceRead } from './mage-tower/workspace-data.ts';
import { Button } from './mage-tower/components/ui/button.tsx';
export interface DocumentHandle extends DirtyHandle { collect(): BodyDraft[]; flush(): void }
const MarkdownEditor = lazy(() => import('./MarkdownEditor.tsx').then(module => ({ default: module.MarkdownEditor })));
const bodyKey = (ref: ReturnType<typeof bodyRefs>[number]) => `${ref.fieldId}:${ref.resource}:${ref.version}`;

export const WikiDocument = forwardRef<DocumentHandle, { object: ContentObject; state: WorkspaceState; editing: boolean; workbench?: boolean; onEdit(): void; onOpen: OpenEntry; loadVersion?(state: WorkspaceState, id: string, version: number): Promise<ResourceVersion> }>(function WikiDocument({ object, state, editing, workbench, onEdit, onOpen, loadVersion }, ref) {
  const refs = bodyRefs(state, object);
  const [selected, setSelected] = useState(refs[0] ? bodyKey(refs[0]) : 'new');
  const drafts = useRef(new Map<string, BodyDraft & { original: string }>());
  const chosen = refs.find(r => bodyKey(r) === selected) ?? refs[0];
  const active = chosen ? bodyKey(chosen) : 'new';
  const loaded = useWorkspaceRead(loadVersion && chosen ? chosen.resource + ':' + chosen.version : '', () => loadVersion!(state, chosen!.resource, chosen!.version));
  const [, update] = useState(0), [generation, setGeneration] = useState(0), [linkId, setLinkId] = useState('');
  const [mode, setMode] = useState<'read' | 'edit' | 'source'>('read');
  const editor = useRef<EditorHandle>(null);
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
  if (workbench && !editing) return <section className="rich-text workbench-entry-body" aria-label="条目正文">
    {refs.length > 1 && <label className="entry-resource">正文资源<select aria-label="选择正文资源" value={active} onChange={event => setSelected(event.target.value)}>
      {refs.map(ref => <option key={bodyKey(ref)} value={bodyKey(ref)}>{ref.fieldName} · v{ref.version}</option>)}
    </select></label>}
    {readError ? <p role={loaded.loading ? 'status' : 'alert'}>{readError}{loaded.error && <Button className="ml-2" size="sm" variant="outline" onClick={loaded.retry}>重新读取正文</Button>}</p>
      : text.trim() ? <WikiMarkdown text={text} state={state} onOpen={onOpen} /> : <p className="reading-description">还没有正文。</p>}
  </section>;
  return <section className="wiki-document" aria-label="条目正文">
    {loaded.error && <button type="button" onClick={loaded.retry}>重新读取正文</button>}
    <div className="wiki-toolbar"><div className="view-tabs"><button aria-pressed={mode === 'read' || !editing} onClick={() => changeMode('read')}>阅读正文</button><button disabled={Boolean(readError)} aria-pressed={editing && mode === 'edit'} onClick={() => changeMode('edit')}>编辑正文</button><button disabled={Boolean(readError)} aria-pressed={editing && mode === 'source'} onClick={() => changeMode('source')}>正文源码</button></div></div>
    {refs.length > 1 && <label>正文资源<select aria-label="选择正文资源" value={active} onChange={e => { flush(); setSelected(e.target.value); if (loadVersion) setMode('read'); setGeneration(n => n + 1); }}>{refs.map(r => <option key={bodyKey(r)} value={bodyKey(r)}>{r.fieldName} · {r.resource.slice(0, 8)} · v{r.version}</option>)}</select></label>}
    {!refs.length && <p className="wiki-note">还没有正文。编辑并保存条目时会一同添加。</p>}
    {readError && <p className="inline-error" role={loaded.loading ? 'status' : 'alert'}>{readError}</p>}
    {!readError && editing && mode !== 'read' && <div className="wiki-link-insert"><select aria-label="插入双链目标" value={linkId} onChange={e => setLinkId(e.target.value)}><option value="">选择已有条目</option>{state.objects.filter(o => o.id !== object.id).map(o => <option key={o.id} value={o.id}>{titleOf(state, o)}</option>)}</select><button disabled={!linkId} onClick={() => {
      const current = mode === 'edit' ? editor.current?.read() ?? text : text, target = state.objects.find(o => o.id === linkId);
      if (!target) return;
      store(current + `\n[[${target.id}|${titleOf(state, target).replace(/[\[\]|\n]/g, '')}]]`); setGeneration(n => n + 1);
    }}>插入条目引用</button></div>}
    {!readError && <div className="wiki-paper">{!editing || mode === 'read' ? <WikiMarkdown text={text} state={state} onOpen={onOpen} /> : mode === 'source' ? <textarea className="source-editor" aria-label="条目Markdown源码" value={text} onChange={e => store(e.target.value)} /> : <Suspense fallback={<p role="status">正在打开编辑器…</p>}><MarkdownEditor key={`${active}:${generation}`} ref={editor} value={text} onChange={store} /></Suspense>}</div>}
  </section>;
});
