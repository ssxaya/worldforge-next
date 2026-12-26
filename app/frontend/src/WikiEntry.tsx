import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Pencil } from 'lucide-react';
import type { ContentObject, ResourceVersion, WorkspaceCommand, WorkspaceState } from '../../contracts/workspace.ts';
import { EntryProfile } from './components/entry-profile.tsx';
import type { DirectoryEntry, FileVersions } from '../../contracts/workspace-read.ts';
import { isFolder, locationsOf, saveEntry, titleOf } from '../../client/wiki.ts';
import { WikiDocument, type DocumentHandle } from './WikiDocument.tsx';
import { WikiFields, writableFields, decodeFields } from './WikiFields.tsx';
import { useDirtyGuard, type DirtyHandle } from './hooks/useDirtyGuard.ts';
import type { OpenEntry } from './WikiMarkdown.tsx';
import { UncertainWorkspaceSave, useWorkspaceRead } from './workspace-data.ts';
import {api} from './api.ts';
import {useLanguage} from './language.tsx';
import { Button } from './components/ui/button.tsx';
import type { Quote } from './hooks/use-creation-chat.ts';
import { LiveReadingPage as ReadingPage, type Article } from './components/article-view.tsx';

type WorkbenchEntry = { toolbar: HTMLElement | null; active: boolean; blocked: boolean; article: Article; readStatus: ReactNode; linked: DirectoryEntry[]; related: { relation: boolean; href: string; title: string }[]; details: ReactNode; quote?(item: Quote): void };

export const WikiEntry = forwardRef<DirtyHandle, { object: ContentObject; state: WorkspaceState; execute(c: WorkspaceCommand): Promise<WorkspaceState>; onOpen: OpenEntry; loadVersion?(state: WorkspaceState, id: string, version: number): Promise<ResourceVersion>; loadVersions?(worldId: string, id: string): Promise<FileVersions>; workbench?: WorkbenchEntry }>(function WikiEntry({ object, state, execute, onOpen, loadVersion, loadVersions, workbench }, ref) {
  const [base, setBase] = useState(state), [fields, setFields] = useState(() => writableFields(state, object));
  const [editing, setEditing] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [generation, setGeneration] = useState(0);
  const document = useRef<DocumentHandle>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const restoreFocus = useRef(false);
  const [pending, setPending] = useState<WorkspaceCommand>();
  const [readingTab, setReadingTab] = useState('reading');
  const original = base.objects.find(o => o.id === object.id)!;
  const {t}=useLanguage();
  const [offset,setOffset]=useState(0);
  const [extra,setExtra]=useState<WorkspaceState['resources']>([]);
  const page=useWorkspaceRead(editing && workbench ? [object.worldId,object.id,base.revision,offset].join(':') : '',
    ()=>api.resourcePage(object.worldId,offset));
  const stale=page.data && page.data.revision!==base.revision;
  const resources=editing && workbench ? [...new Map([...base.resources,...extra,...(!stale && page.data ? page.data.files : [])]
    .map(file=>[file.id,file])).values()] : base.resources;
  const visible = { ...base, resources, objects: state.objects.map(entry => entry.id === original.id ? original : entry) };
  const systemFields = Object.fromEntries(Object.entries(original.fields).filter(([id]) => id.startsWith('sys.')));
  const dirty = () => busy || Boolean(pending) || JSON.stringify(fields) !== JSON.stringify(writableFields(base, original)) || Boolean(document.current?.dirty());
  useDirtyGuard(ref, dirty);
  const reset = (next: WorkspaceState) => { setBase(next); setFields(writableFields(next, next.objects.find(o => o.id === object.id)!)); setGeneration(n => n + 1); };
  useEffect(() => { if (!editing && !busy) reset(state); }, [state.revision]);
  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    if (workbench?.active) (editing ? editorHeading.current : editButton.current)?.focus();
  }, [editing, workbench?.active]);
  const begin = () => {
    setExtra([]); setOffset(0);
    if (!editing) { restoreFocus.current = Boolean(workbench); setEditing(true); setError(''); setNotice(''); }
  };
  function cancel() {
    if (!dirty() || window.confirm('放弃此条目尚未保存的正文和字段修改？')) {
      restoreFocus.current = Boolean(workbench); reset(state); setEditing(false); setError('');
    }
  }
  async function save() {
    const bodies = document.current?.collect() ?? [];
    setBusy(true); setError(''); setNotice('');
    try {
      const encoded = decodeFields(base, fields), candidate = { ...original, fields: { ...systemFields, ...encoded } };
      if (isFolder(visible, candidate) && visible.objects.some(o => o.id !== object.id && o.worldId === object.worldId && isFolder(visible, o) && titleOf(visible, o) === titleOf(visible, candidate) && (locationsOf(visible, candidate).length ? locationsOf(visible, candidate).some(id => locationsOf(visible, o).includes(id)) : !locationsOf(visible, o).length))) throw new Error('此位置已有同名文件夹，请改名或取消，不会自动合并。');
      const next = await execute(pending ?? saveEntry({...base,resources}, original, encoded, bodies));
      restoreFocus.current = Boolean(workbench); setPending(undefined); reset(next); setEditing(false); setNotice('条目已保存，正文和字段一起生效');
    } catch (e) {
      setPending(e instanceof UncertainWorkspaceSave ? e.command : undefined);
      setError((e as Error).message);
    } finally { setBusy(false); }
  }
  const saveLabel = busy ? '正在保存…' : pending ? '核对并重试原保存' : '保存条目';
  const article = <WikiDocument key={generation} ref={document} state={visible}
    object={{ ...original, fields: { ...systemFields, ...Object.fromEntries(Object.entries(fields).filter(([id]) => base.definitions.find(d => d.id === id)?.type !== 'json')) } }}
    editing={editing} active={workbench?.active} workbench={Boolean(workbench)} onEdit={begin} onOpen={onOpen} loadVersion={loadVersion} quote={workbench?.quote} />;
  const fieldList = <WikiFields state={visible} object={original} fields={fields} editing={editing} workbench={Boolean(workbench)}
    setFields={next => { document.current?.flush(); setFields(next); }} loadVersions={loadVersions} />;
  const editAction = <Button ref={editButton} variant="outline" size="sm" aria-label="编辑条目" disabled={workbench?.blocked} onClick={begin}><Pencil />编辑</Button>;
  const editActions = <div className="entry-edit-actions">
    <Button size="sm" variant="ghost" disabled={busy || Boolean(pending)} onClick={cancel}>取消编辑</Button>
    <Button size="sm" onClick={() => void save()} disabled={busy}>{saveLabel}</Button>
  </div>;
  const status = <>
    {error && <p role="alert" className="inline-error">未保存：{error} 正文和字段输入均已保留。版本冲突时请先复制本地内容，再重新读取。</p>}
    {(busy || notice) && <p role="status" className="wiki-note">{busy ? '正在保存' : notice}</p>}
  </>;
  if (workbench) {
    const actions = editing ? editActions : editAction;
    return <>
      {workbench.active && (workbench.toolbar ? createPortal(actions, workbench.toolbar) : actions)}
      <ReadingPage article={workbench.article} status={<>{workbench.readStatus}{status}</>}
        tab={readingTab} changeTab={setReadingTab} body={article} fields={fieldList}
        profile={!editing && !isFolder(visible, original) && original.fields['sys.kind']?.[0] === 'entry'
          ? <EntryProfile key={JSON.stringify([original.worldId, original.id, base.revision])} state={visible} object={original}
              linked={workbench.linked} active={workbench.active && readingTab === 'reading'} showFields={() => setReadingTab('fields')} /> : undefined}
        related={workbench.related} relations={workbench.details}
        editor={editing ? <section className="wiki-entry-editor" aria-label="条目阅读与编辑">
          <header className="wiki-editor-heading">
            <h2 ref={editorHeading} tabIndex={-1} className="entry-editor-heading">编辑条目</h2>
            <p className="wiki-note">正文和字段一起保存。</p>
          </header>
          {base.revision !== state.revision && <p className="wiki-note">资料版本已变化；本地输入保留，保存时会核对冲突。</p>}
          <div className="wiki-editor-sections" inert={busy || Boolean(pending)}>{article}
            {page.loading && <span role="status">{t('busy')}</span>}
            {stale && <span role="alert">{t('resourceStale')}</span>}
            {page.error && <span role="alert">{page.error} <Button variant="outline" onClick={page.retry}>{t('retry')}</Button></span>}
            {!stale && page.data?.files.length===50 && <Button variant="outline" onClick={()=>{
              setExtra(resources);setOffset(offset+50);
            }}>{t('moreResources')}</Button>}
            {fieldList}</div>
        </section> : undefined} />
    </>;
  }
  return <section className="wiki-entry-editor" aria-label="条目阅读与编辑">
    <div className="wiki-toolbar">
      <button aria-pressed={!editing} onClick={cancel} disabled={busy || Boolean(pending)}>阅读条目</button>
      <button aria-pressed={editing} onClick={begin} disabled={busy}>编辑条目</button>
      {editing && <><button className="button-primary" disabled={busy} onClick={() => void save()}>{saveLabel}</button>
        <button disabled={busy || Boolean(pending)} onClick={cancel}>取消编辑</button></>}
    </div>
    {editing && <p className="wiki-note">正文和字段共同保存。切换正文显示方式不会丢掉草稿。</p>}
    {editing && base.revision !== state.revision && <p className="wiki-note">资料版本已变化；本地输入保留，保存时会核对冲突。</p>}
    {status}
    <div inert={busy || Boolean(pending)}>
      {article}{fieldList}
    </div>
  </section>;
});
