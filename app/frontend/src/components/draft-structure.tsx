import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DraftNetwork } from './draft-network.tsx';
import { PeekBrowser, StoredContent } from './draft-peek.tsx';
import { LiveProposal, previewable } from './live-proposal.tsx';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { useLanguage } from '../language.tsx';
import { BookOpen, Link2, Plus, X } from 'lucide-react';
import { renameObject, titleOf, type DraftFieldChange, type DraftStructureChanges, type DraftStructureItem } from '../../../client/wiki.ts';
import type { DirectoryEntry, EntryDetail } from '../../../contracts/workspace-read.ts';
import { api } from '../api.ts';
import { decodeFields, WikiFields } from '../WikiFields.tsx';
import { useWorkspaceRead, workspaceState } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { draftEntryFields, draftFieldChanges, draftFieldVersions } from './draft-entry-fields.ts';
import { DraftFieldsForm } from './draft-fields-form.tsx';
import { DraftRelationshipGraph } from './draft-relationship-graph.tsx';
import { useDraftRelations, type DraftStructureRow as Row } from './draft-relations.ts';
import { DraftStructureTable } from './draft-structure-table.tsx';
import { ReadStatus } from './live-workspace.tsx';
import { SettingsSelect } from './settings-select.tsx';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { Input } from './ui/input.tsx';
import { useDraftGraphPositions } from './use-draft-graph-drag.ts';

const newRelation = 'new-relation';
const newEntry = 'new-entry';
type Endpoints = { source: string; target: string };

function relationFields(detail: EntryDetail) {
  return (['source', 'target'] as const).map(mark => detail.definitions.filter(field => field.marks.includes(mark)
    && (detail.object.fields[field.id]?.length ?? 0) > 0));
}

export function relationIds(detail: EntryDetail) {
  return relationFields(detail).map(fields => fields.flatMap(field => (detail.object.fields[field.id] ?? []).flatMap(
    value => value && typeof value === 'object' && 'ref' in value ? [String(value.ref)] : [],
  )));
}

function RelationLabel({ id, revision, active, endpoints, names, load }: {
  id: string; revision: number; active: boolean; endpoints?: Endpoints; names: Map<string, string>; load(id: string): Promise<EntryDetail>;
}) {
  const marker = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (endpoints || !active || !marker.current) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting)), { rootMargin: '80px' });
    observer.observe(marker.current);
    return () => observer.disconnect();
  }, [active, endpoints]);
  const detail = useWorkspaceRead(endpoints ? '' : id, () => load(id), active && visible, revision);
  const ends = endpoints ? [[endpoints.source], [endpoints.target]] : detail.data ? relationIds(detail.data) : undefined;
  const labels = new Map(detail.data?.linked.map(item => [item.id, item.title]));
  for (const [key, name] of names) labels.set(key, name);
  return <span ref={marker} className="draft-relation-label">
    {ends ? ends.map(side => side.map(id => labels.get(id) ?? '未命名').join('、') || '未指定').join(' → ')
      : detail.error ? '暂不可读' : '读取中…'}
  </span>;
}

export function DraftStructure({ worldId, revision, active, entries, root, structure, change, save, hasChanges, saving, restoreSaveFocus, locked, archived, workspace, notes, previewTask, children }: {
  worldId: string; revision: number; active: boolean; entries: DirectoryEntry[]; root?: EntryDetail;
  structure: DraftStructureChanges; change(value: DraftStructureChanges): void;
  save(value: DraftStructureChanges): Promise<void>; hasChanges: boolean; saving: boolean; restoreSaveFocus(): boolean;
  locked: boolean; archived: boolean; workspace: boolean; previewTask?:string; notes: string; children: ReactNode;
}) {
  const [dialog, setDialog] = useState<'entries' | 'fields'>('entries');
  const [opened, setOpened] = useState(false);
  const [selection, setSelection] = useState('');
  const [showTable, setShowTable] = useState(true);
  const { t } = useLanguage();
  type View = 'graph' | 'list' | 'table' | 'overview';
  const preference = 'worldforge.draft.view.' + worldId;
  const [view, updateView] = useState<View>(() => {
    if (!workspace) return 'graph';
    try {
      const stored = worldId && localStorage.getItem(preference);
      if (stored === 'overview') return stored;
    } catch { /* Preferences are optional. */ }
    return 'table';
  });
  function setView(next: View) {
    updateView(next);
    try { if (workspace && worldId) localStorage.setItem(preference, next); } catch { /* session only */ }
  }
  const graphPositions = useDraftGraphPositions(worldId);
  const trigger = useRef<HTMLElement | SVGElement>(null);
  const editStructure = useRef<HTMLButtonElement>(null);
  const attemptedSave = useRef(false);
  const deletedRelation = useRef(false);
  const relationReads = useRef(new Map<string, { revision: number; request: Promise<EntryDetail> }>());
  const readRelation = (id: string) => {
    const cached = relationReads.current.get(id);
    if (cached?.revision === revision) return cached.request;
    const request = api.entry(worldId, id).catch(error => {
      if (relationReads.current.get(id)?.request === request) relationReads.current.delete(id);
      throw error;
    });
    relationReads.current.set(id, { revision, request });
    return request;
  };
  const close = () => setOpened(false);
  const persist = async (next: DraftStructureChanges) => {
    attemptedSave.current = true;
    change(next);
    await save(next);
    close();
  };
  const finishItem = () => { if (showTable) setSelection(''); else close(); };
  useEffect(() => { if (!active) setOpened(false); }, [active]);
  function open(kind: 'entries' | 'fields', element: HTMLElement | SVGElement, id = '') {
    trigger.current = element;
    attemptedSave.current = false;
    deletedRelation.current = false;
    setSelection(id);
    setShowTable(!id);
    setDialog(kind);
    setOpened(true);
  }
  const rows: Row[] = [...entries.filter(item => item.kind !== 'world').map(item => ({
    ...item, title: structure.updates[item.id]?.title ?? item.title, changed: Boolean(structure.updates[item.id]),
  })), ...structure.items.map(item => ({ ...item, staged: true }))];
  const definitions = root?.definitions ?? [];
  const referenceFields = new Set([...definitions, ...structure.fields].filter(field => field.type === 'reference').map(field => field.id));
  const references = (fields: Record<string, unknown[]> | undefined, id: string) => Object.entries(fields ?? {}).some(
    ([field, values]) => referenceFields.has(field) && values.some(value => value && typeof value === 'object' && 'ref' in value && value.ref === id),
  );
  const names = new Map(rows.map(item => [item.id, item.title]));
  const endpoints = (row: Row) => {
    const staged = structure.items.find(item => item.id === row.id);
    return staged?.kind === 'relation' ? staged : structure.updates[row.id]?.endpoints;
  };
  const relationData = useDraftRelations(rows, revision, active && (workspace || view === 'graph' || opened && dialog === 'entries'), endpoints, async id => {
    const detail = await readRelation(id);
    return { ends: relationIds(detail), linked: detail.linked };
  });
  const relation = (row: Row) => row.kind === 'relation'
    ? <RelationLabel id={row.id} revision={revision} active={active} endpoints={endpoints(row)} names={names} load={readRelation} /> : null;
  const typeLabel = (row: Row) => row.relationDefinition ? '关系定义' : row.kind === 'relation' ? '关系' : row.folder ? '文件夹' : '条目';
  const stateLabel = (row: Row) => row.staged || row.changed ? '待保存' : '';
  const actions = (row: Row) => {
    const used = row.staged && (structure.items.some(item => item.kind === 'relation' ? item.source === row.id || item.target === row.id
      : item.id !== row.id && references(item.fields, row.id))
      || Object.values(structure.updates).some(item => item.changes.some(change => change.type === 'object.update' && references(change.set, row.id))));
    return <>
      {!archived && <Button size="xs" variant="ghost" disabled={locked} aria-label={`编辑 ${row.title}`}
        onClick={event => open('entries', event.currentTarget, row.id)}>编辑</Button>}
      {row.staged && !used && <Button size="icon-xs" variant="ghost" disabled={locked} aria-label={`移除 ${row.title}`}
        onClick={() => change({ ...structure, items: structure.items.filter(item => item.id !== row.id) })}><X /></Button>}
    </>;
  };
  const title = (row: Row) => row.staged ? row.title : <a href={pathFor(worldId, 'wiki', row.id)}>{row.title}</a>;
  const { view: live } = useLiveCollaboration();
  const [choice, choose] = useState<string>();
  const tasks = live?.tasks ?? [];
  const proposals = workspace ? tasks.filter(task => previewable(task,worldId,tasks)) : [];
  const proposal = choice === '' ? undefined : choice ? proposals.find(task => task.id === choice) : proposals.at(-1);
  useEffect(() => {
    if (workspace && previewTask) { choose(previewTask); updateView('table'); }
  }, [previewTask]);
  useEffect(() => {
    if (choice === undefined && live) choose(proposal?.id ?? '');
  }, [choice,proposal?.id,!!live]);
  const counts = new Map<string, number>();
  for (const edge of relationData.edges) for (const id of new Set([...edge.source, ...edge.target])) counts.set(id, (counts.get(id) ?? 0) + 1);
  const browserRows = relationData.entries.map(row => ({
    id: row.id, title: row.title, type: t(row.relationDefinition ? 'dwDefinition' : row.folder ? 'dwFolder' : 'dwKind'),
    links: relationData.loading || relationData.failed ? undefined : counts.get(row.id) ?? 0,
    status: stateLabel(row) ? t('dwPending') : t('dwSaved'), tone: stateLabel(row) ? 'pending' as const : undefined,
  }));
  const network = workspace && !relationData.loading && !relationData.failed && <DraftNetwork rows={browserRows}
    source={t('dwDraft')} edit={locked ? undefined : (id,trigger)=>open('entries',trigger,id)}
    edges={relationData.edges.map(({source,target,row,description})=>({source,target,id:row.id,title:row.title,description}))}/>;
  return <section className="draft-structure" aria-label="结构">
    <div className={workspace ? 'sr-only' : 'draft-structure-head'}><h2>结构</h2></div>
    {children}
    <div className="draft-entries">
      <div className="draft-graph-heading">
        <h3>条目与关系</h3>
        <div className="draft-view-toggle" role="group" aria-label="条目关系视图">
          {workspace && <Button size="xs" variant={view === 'table' ? 'secondary' : 'ghost'} aria-pressed={view === 'table'} onClick={() => setView('table')}>{t('dwTable')}</Button>}
          {!workspace && <><Button size="xs" variant={view === 'graph' ? 'secondary' : 'ghost'} aria-pressed={view === 'graph'} onClick={() => setView('graph')}>关系图</Button>
          <Button size="xs" variant={view === 'list' ? 'secondary' : 'ghost'} aria-pressed={view === 'list'} onClick={() => setView('list')}>列表</Button></>}
          {workspace && <Button size="xs" variant={view === 'overview' ? 'secondary' : 'ghost'} aria-pressed={view === 'overview'} onClick={() => setView('overview')}>{t('dwOverview')}</Button>}
        </div>
      </div>
      {view === 'table' && proposals.length > 0 && <div className="dw-sources">
        <Button size="sm" variant={!proposal ? 'secondary' : 'ghost'} aria-pressed={!proposal} onClick={() => choose('')}>{t('dwDraft')} · {browserRows.length}</Button>
        <Button size="sm" variant={proposal ? 'secondary' : 'ghost'} aria-pressed={!!proposal} onClick={() => choose(proposals.at(-1)?.id)}>{t('dwProposals')}</Button>
        {proposals.length > 1 && <SettingsSelect label={t('dwTasks')} value={proposal?.id ?? proposals.at(-1)!.id}
          options={proposals.map((item,i) => ({value:item.id,label:t('dwTurn',{n:i+1,title:item.title.slice(0,25)})}))} onChange={choose} />}
      </div>}
      {relationData.failed && (view === 'graph' || workspace && (view === 'overview' || !proposal)) && <p role="alert">{t('dwRetry')} <Button size="xs" variant="outline" onClick={relationData.retry}>{t('retry')}</Button></p>}
      {view === 'table' ? proposal ? <LiveProposal key={proposal.id} task={proposal} revision={revision} active={active}/> : <PeekBrowser network={network} label={t('dwRows')} rows={browserRows} locked={locked}
        actions={<Button disabled={locked} size="sm" onClick={event => open('entries', event.currentTarget, newEntry)}><Plus/>{t('dwNew')}</Button>}
        links={id => relationData.edges.flatMap(edge => {
          const incoming = edge.target.includes(id);
          return (incoming ? edge.source : edge.source.includes(id) ? edge.target : []).flatMap(other =>
            names.has(other) ? [{id:other,title:names.get(other)!,label:edge.row.title,incoming}] : []);
        })}
        detail={id => <>
          <StoredContent worldId={worldId} id={id} revision={revision} root={root} changes={structure}/>
          <div className="live-actions">
            <Button variant="outline" size="sm" disabled={locked} onClick={event => open('entries',event.currentTarget,id)}>{t('dwEditDraft')}</Button>
            {entries.some(entry => entry.id === id) && <Button asChild size="sm" variant="ghost"><a href={pathFor(worldId,'wiki',id)}>{t('dwViewWiki')}</a></Button>}
          </div>
        </>} />
        : view === 'overview' ? <div className="dw-container"><div className="dw-split"><div className="dw-overview">
          <strong>{t('dwTotals', { entries: browserRows.length, links: rows.length - browserRows.length })}</strong>
          <p>{notes || t('dwNoRows')}</p>
          {proposal?.conversation?.reply && <section>
            <h4>{t('dwProposals')}</h4><p>{proposal.conversation.reply.blueprint}</p>
            {proposal.conversation.reply.assessment?.established.map((item,i) => <p key={i}>{item}</p>)}
            {proposal.conversation.reply.coverage !== undefined && <p>{t('dwMaterialInput',{size:proposal.conversation.reply.coverage,count:proposal.conversation.reply.batchCount ?? 0})}</p>}
            <h4>{t('dwQuestions')}</h4>
            {[...proposal.conversation.reply.assessment?.deferred ?? [],...proposal.conversation.reply.structure?.openQuestions ?? []].map((item,i) => <p key={i}>{item}</p>)}
          </section>}
        </div>{network}</div></div>
        : view === 'graph' ? <DraftRelationshipGraph data={relationData} typeLabel={typeLabel} locked={locked && !archived} {...graphPositions}
        archived={archived} edit={(row, element) => {
          if (archived) window.location.hash = pathFor(worldId, 'wiki', row.id);
          else open('entries', element, row.id);
        }} /> : !rows.length ? <p className="draft-muted">还没有条目或关系。</p>
        : <ul className="draft-structure-list" aria-label="条目与关系列表">{rows.map(row => <li key={row.id}>
          {row.kind === 'relation' ? <Link2 size={15} /> : <BookOpen size={15} />}
          <div className="draft-structure-label">{title(row)}{relation(row)}</div>
          <span className="draft-muted">{stateLabel(row) || typeLabel(row)}</span>
          {actions(row)}
        </li>)}</ul>}
      {!archived && <div className="draft-entries-actions">
        {structure.fields.length > 0 && <span className="draft-muted" role="status">{structure.fields.length} 个字段待保存</span>}
        <Button size="sm" variant="ghost" disabled={locked} onClick={event => open('fields', event.currentTarget)}>管理字段</Button>
        <Button size="sm" variant="outline" disabled={locked || !rows.some(row => row.kind === 'entry' && !row.relationDefinition)}
          onClick={event => open('entries', event.currentTarget, newRelation)}>添加关系</Button>
        <Button ref={editStructure} size="sm" variant="outline" disabled={locked} onClick={event => open('entries', event.currentTarget)}>编辑条目与关系</Button>
      </div>}
    </div>
    <Dialog open={active && opened} onOpenChange={value => { if (!value && !saving) close(); }}>
      <DialogContent className={dialog === 'entries' && showTable ? 'draft-edit-dialog draft-table-dialog' : 'draft-edit-dialog'}
        overlayClassName="draft-edit-overlay" showCloseButton={!saving} onCloseAutoFocus={event => {
        event.preventDefault();
        if (!active) return;
        if (attemptedSave.current && restoreSaveFocus()) return;
        if (deletedRelation.current) { editStructure.current?.focus(); return; }
        if (trigger.current?.getClientRects().length && !trigger.current.matches(':disabled')) trigger.current.focus();
        else editStructure.current?.focus();
      }}>
        <DialogHeader>
          <DialogTitle>{dialog === 'fields' ? '管理字段' : '编辑条目与关系'}</DialogTitle>
          <DialogDescription>{dialog === 'fields' ? '设置此世界的字段' : '编辑条目名称、字段和关系。'}</DialogDescription>
        </DialogHeader>
        {dialog === 'fields' ? <DraftFieldsForm definitions={definitions} staged={structure.fields} worldId={worldId} saving={saving}
          cancel={close} apply={field => void persist({ ...structure, fields: [...structure.fields.filter(item => item.id !== field.id), field] })} />
          : selection ? <DraftItemEditor key={selection} worldId={worldId} root={root} fields={structure.fields} saving={saving} batch={showTable}
            directory={[...entries, ...structure.items.map(item => ({ id: item.id, worldId, title: item.title, kind: item.kind, folder: false, relationDefinition: false, locations: [] }))]}
            row={rows.find(item => item.id === selection)} staged={structure.items.find(item => item.id === selection)}
            newKind={selection === newEntry ? 'entry' : 'relation'}
            update={structure.updates[selection]} options={rows.filter(item => item.kind === 'entry' && !item.relationDefinition)}
            cancel={finishItem} remove={async detail => {
              const id = detail.object.id;
              const updates = { ...structure.updates };
              delete updates[id];
              attemptedSave.current = true;
              deletedRelation.current = true;
              await save({ ...structure, updates, removedRelations: {
                ...structure.removedRelations, [id]: { title: titleOf(workspaceState(detail), detail.object), observedVersion: Number(detail.object.fields['sys.version']?.[0]) },
              } });
              close();
            }} apply={(item, update, stage) => {
              let next: DraftStructureChanges;
              if (update) {
                const updates = { ...structure.updates };
                if (update.changes.length) updates[item.id] = update;
                else delete updates[item.id];
                next = { ...structure, updates };
                if (!stage && !hasChanges && !update.changes.length) { finishItem(); return; }
              } else next = { ...structure, items: [...structure.items.filter(row => row.id !== item.id), item] };
              if (stage) { change(next); finishItem(); }
              else void persist(next);
            }} /> : <DraftStructureTable data={relationData} typeLabel={typeLabel} stateLabel={stateLabel} edit={setSelection} saving={saving} hasChanges={hasChanges}
              finish={() => { if (hasChanges) void persist(structure); else close(); }}
              addEntry={() => setSelection(newEntry)} addRelation={() => setSelection(newRelation)} />}
      </DialogContent>
    </Dialog>
  </section>;
}

type ItemEditorProps = {
  worldId: string; root?: EntryDetail; fields: DraftFieldChange[]; directory: DirectoryEntry[];
  row?: Row; newKind: 'entry' | 'relation'; staged?: DraftStructureItem; update?: DraftStructureChanges['updates'][string];
  options: Row[]; saving: boolean; batch: boolean; cancel(): void;
  remove(detail: EntryDetail): Promise<void>;
  apply(item: DraftStructureItem, changes: DraftStructureChanges['updates'][string] | undefined, stage: boolean): void;
};

function DraftItemEditor(props: ItemEditorProps) {
  const { worldId, row, staged } = props;
  const remote = useWorkspaceRead(row && !staged ? row.id : '', () => api.entry(worldId, row!.id));
  if (row && !staged && !remote.data) return <ReadStatus {...remote} />;
  return <DraftItemFields {...props} detail={remote.data} />;
}

function DraftItemFields({ worldId, root, fields, directory, row, newKind, staged, detail, update, options, saving, batch, cancel, remove, apply }: ItemEditorProps & { detail?: EntryDetail }) {
  const kind = row ? row.kind === 'entry' ? 'entry' : 'relation' : newKind;
  const [id] = useState(() => row?.id ?? crypto.randomUUID());
  const [entry] = useState(() => kind === 'entry'
    ? draftEntryFields(worldId, id, directory, root, detail, fields, staged?.kind === 'entry' ? staged.fields : undefined, update)
    : undefined);
  const [values, setValues] = useState(entry?.initial ?? {});
  const [fieldError, setFieldError] = useState('');
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelRemoval = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirmRemoval) cancelRemoval.current?.focus(); }, [confirmRemoval]);
  const ends = detail && kind === 'relation' ? relationIds(detail) : undefined;
  const [sourceFields, targetFields] = detail && ends ? relationFields(detail) : [[], []];
  const simpleEnds = ends?.every(side => side.length === 1) && sourceFields.length === 1 && targetFields.length === 1
    && sourceFields[0]!.id !== targetFields[0]!.id;
  const canConnect = kind === 'relation' && (!detail || simpleEnds);
  const previous = staged?.kind === 'relation' ? staged : update?.endpoints;
  const [title, setTitle] = useState(row?.title ?? '');
  const [source, setSource] = useState(previous?.source ?? ends?.[0]?.[0] ?? '');
  const [target, setTarget] = useState(previous?.target ?? ends?.[1]?.[0] ?? '');
  const emptyOptions = [{ value: '', label: '选择条目' }, ...options.map(item => ({ value: item.id, label: item.title }))];
  const endpointOptions = (selected: string) => selected && !options.some(item => item.id === selected)
    ? [...emptyOptions, { value: selected, label: detail?.linked.find(item => item.id === selected)?.title ?? '当前条目' }] : emptyOptions;
  const missing = !title.trim() || canConnect && (!source || !target);
  if (confirmRemoval && detail) return <div className="draft-quick-form">
    <p role="status">删除「{row?.title}」？两端条目会保留。</p>
    <DialogFooter>
      <Button ref={cancelRemoval} type="button" variant="ghost" disabled={saving} onClick={() => {
        setConfirmRemoval(false);
        requestAnimationFrame(() => deleteButton.current?.focus());
      }}>返回编辑</Button>
      <Button type="button" variant="destructive" disabled={saving} onClick={() => void remove(detail)}>{saving ? '删除中…' : '确认删除关系'}</Button>
    </DialogFooter>
  </div>;
  return <form className="draft-quick-form draft-table-view" onSubmit={event => {
    event.preventDefault();
    if (missing || saving) return;
    const stage = batch && (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'stage';
    const name = title.trim();
    let encoded: Record<string, unknown[]> = {};
    try { if (entry) encoded = decodeFields(entry.state, values); }
    catch { setFieldError('JSON 字段格式有误，请检查后再应用。'); return; }
    const editedFields = draftFieldChanges(entry?.stored ?? {}, encoded);
    const versioned = detail ? [...Object.keys(editedFields.set), ...editedFields.unset] : Object.keys(encoded);
    const fieldVersions = entry && draftFieldVersions(entry.state.definitions, versioned);
    const item: DraftStructureItem = kind === 'entry' ? { id, title: name, kind, fields: encoded, fieldVersions } : { id, title: name, kind, source, target };
    if (!detail) { apply(item, undefined, stage); return; }
    const state = workspaceState(detail);
    const renamed = name === titleOf(state, detail.object) ? { changes: [], set: {}, unset: [] } : renameObject(state, detail.object, name);
    const endpoints = canConnect && (source !== ends?.[0]?.[0] || target !== ends?.[1]?.[0]) ? { source, target } : undefined;
    const refs: Record<string, unknown[]> = {};
    if (endpoints && source !== ends?.[0]?.[0]) refs[sourceFields[0]!.id] = [{ ref: source }];
    if (endpoints && target !== ends?.[1]?.[0]) refs[targetFields[0]!.id] = [{ ref: target }];
    const set = { ...renamed.set, ...refs, ...editedFields.set };
    const unset = [...renamed.unset, ...editedFields.unset];
    const changes = Object.keys(set).length || unset.length
      ? [...renamed.changes, { type: 'object.update' as const, id, set, unset }] : [];
    apply(item, { title: name, endpoints, observedVersion: Number(detail.object.fields['sys.version']?.[0]), changes, fieldVersions }, stage);
  }}>
    <fieldset className="draft-item-fields" disabled={saving}>
      <label className="wiki-control">{kind === 'entry' ? '条目名称' : '关系名称'}
        <Input autoFocus value={title} onChange={event => setTitle(event.target.value)} required maxLength={120} />
      </label>
      {entry && <WikiFields object={entry.object} state={entry.state} fields={values} setFields={setValues}
        editing quickFields={entry.quickFields} loadVersions={api.versions} disabled={saving} />}
      {fieldError && <p role="alert">{fieldError}</p>}
      {canConnect && <>
        <SettingsSelect label="起点" value={source} options={endpointOptions(source)} onChange={setSource} />
        <SettingsSelect label="终点" value={target} options={endpointOptions(target)} onChange={setTarget} />
      </>}
      {kind === 'relation' && detail && !canConnect && <p className="draft-muted">多端点关系可在 Wiki 编辑。</p>}
    </fieldset>
    <DialogFooter>{kind === 'relation' && detail && <Button ref={deleteButton} type="button" variant="ghost" disabled={saving}
      onClick={() => setConfirmRemoval(true)}>删除关系</Button>}
      <Button type="button" variant="ghost" disabled={saving} onClick={cancel}>取消</Button>
      {batch && <Button type="submit" value="stage" variant="outline" disabled={saving || missing}>加入本次编辑</Button>}
      <Button type="submit" disabled={saving || missing}>{saving ? '保存中…' : '保存到草案'}</Button></DialogFooter>
  </form>;
}
