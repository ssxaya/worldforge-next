import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BookOpen, LayoutList, Link2, Plus, Table2, X } from 'lucide-react';
import { renameObject, titleOf, type DraftStructureChanges, type DraftStructureItem } from '../../../client/wiki.ts';
import type { DirectoryEntry, EntryDetail } from '../../../contracts/workspace-read.ts';
import type { Definition } from '../../../contracts/workspace.ts';
import { api } from '../api.ts';
import { useWorkspaceRead, workspaceState } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { DraftFieldsForm } from './draft-fields-form.tsx';
import { ReadStatus } from './live-workspace.tsx';
import { SettingsSelect } from './settings-select.tsx';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { Input } from './ui/input.tsx';

const newRelation = 'new-relation';
type Row = { id: string; title: string; kind: DirectoryEntry['kind']; folder?: boolean; relationDefinition?: boolean; staged?: boolean; changed?: boolean };
type Endpoints = { source: string; target: string };

function relationFields(detail: EntryDetail) {
  return (['source', 'target'] as const).map(mark => detail.definitions.filter(field => field.marks.includes(mark)
    && (detail.object.fields[field.id]?.length ?? 0) > 0));
}

function relationIds(detail: EntryDetail) {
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

export function DraftStructure({ worldId, revision, active, entries, definitions, structure, change, entryTitle, setEntryTitle, locked, archived, children }: {
  worldId: string; revision: number; active: boolean; entries: DirectoryEntry[]; definitions: Definition[];
  structure: DraftStructureChanges; change(value: DraftStructureChanges): void;
  entryTitle: string; setEntryTitle(value: string): void; locked: boolean; archived: boolean; children: ReactNode;
}) {
  const [layout, setLayout] = useState<'cards' | 'table'>(() => new URLSearchParams(window.location.search).get('structure') === 'table' ? 'table' : 'cards');
  const [dialog, setDialog] = useState<'entries' | 'fields'>();
  const [selection, setSelection] = useState('');
  const trigger = useRef<HTMLElement>(null);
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
  const close = () => setDialog(undefined);
  useEffect(() => { if (!active) setDialog(undefined); }, [active]);
  function open(kind: 'entries' | 'fields', element: HTMLElement, id = '') {
    trigger.current = element;
    setSelection(id);
    setDialog(kind);
  }
  const rows: Row[] = [...entries.filter(item => item.kind !== 'world').map(item => ({
    ...item, title: structure.updates[item.id]?.title ?? item.title, changed: Boolean(structure.updates[item.id]),
  })), ...structure.items.map(item => ({ ...item, staged: true }))];
  const names = new Map(rows.map(item => [item.id, item.title]));
  const add = (item: DraftStructureItem) => change({ ...structure, items: [...structure.items, item] });
  const endpoints = (row: Row) => {
    const staged = structure.items.find(item => item.id === row.id);
    return staged?.kind === 'relation' ? staged : structure.updates[row.id]?.endpoints;
  };
  const relation = (row: Row) => row.kind === 'relation'
    ? <RelationLabel id={row.id} revision={revision} active={active} endpoints={endpoints(row)} names={names} load={readRelation} /> : null;
  const typeLabel = (row: Row) => row.relationDefinition ? '关系定义' : row.kind === 'relation' ? '关系' : row.folder ? '文件夹' : '条目';
  const stateLabel = (row: Row) => row.staged || row.changed ? '待保存' : '';
  const actions = (row: Row) => {
    const used = structure.items.some(item => item.kind === 'relation' && (item.source === row.id || item.target === row.id))
      || Object.values(structure.updates).some(item => item.endpoints?.source === row.id || item.endpoints?.target === row.id);
    return <>
      {!archived && <Button size="xs" variant="ghost" disabled={locked} aria-label={`编辑 ${row.title}`}
        onClick={event => open('entries', event.currentTarget, row.id)}>编辑</Button>}
      {row.staged && !used && <Button size="icon-xs" variant="ghost" disabled={locked} aria-label={`移除 ${row.title}`}
        onClick={() => change({ ...structure, items: structure.items.filter(item => item.id !== row.id) })}><X /></Button>}
    </>;
  };
  const title = (row: Row) => row.staged ? row.title : <a href={pathFor(worldId, 'wiki', row.id)}>{row.title}</a>;
  return <section className="draft-structure" aria-label="世界结构">
    <div className="draft-structure-head">
      <BookOpen size={16} /><h2>世界结构</h2>
      <div className="draft-view-controls" role="group" aria-label="世界结构视图">
        <Button size="xs" variant="ghost" aria-pressed={layout === 'cards'} onClick={() => setLayout('cards')}><LayoutList />卡片</Button>
        <Button size="xs" variant="ghost" aria-pressed={layout === 'table'} onClick={() => setLayout('table')}><Table2 />表格</Button>
      </div>
    </div>
    {children}
    <div className="draft-entries">
      <div className="draft-entries-toolbar">
        <h3>条目与关系</h3>
        {!archived && <div className="draft-entries-actions">
          <Button size="sm" variant="outline" disabled={locked} onClick={event => open('entries', event.currentTarget)}>编辑条目与关系</Button>
          <Button size="sm" variant="ghost" disabled={locked} onClick={event => open('fields', event.currentTarget)}>管理字段</Button>
          {structure.fields.length > 0 && <span className="draft-muted" role="status">{structure.fields.length} 个字段待保存</span>}
        </div>}
      </div>
      {!rows.length ? <p className="draft-muted">还没有条目或关系。</p> : layout === 'cards'
        ? <ul className="draft-structure-list" aria-label="条目与关系列表">{rows.map(row => <li key={row.id}>
          {row.kind === 'relation' ? <Link2 size={15} /> : <BookOpen size={15} />}
          <div className="draft-structure-label">{title(row)}{relation(row)}</div>
          <span className="draft-muted">{stateLabel(row) || typeLabel(row)}</span>
          {actions(row)}
        </li>)}</ul>
        : <div className="draft-table-scroll" tabIndex={0}><table className="draft-table" aria-label="世界结构表格">
          <thead><tr><th scope="col">名称</th><th scope="col">类型</th><th scope="col">起点与终点</th><th scope="col">操作</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}><th scope="row">{title(row)}{stateLabel(row) && <span className="draft-table-status">{stateLabel(row)}</span>}</th>
            <td>{typeLabel(row)}</td><td>{relation(row) ?? '—'}</td><td><div className="draft-row-actions">{actions(row)}</div></td>
          </tr>)}</tbody>
        </table></div>}
      {!archived && <form className="draft-entry-input" onSubmit={event => {
        event.preventDefault();
        if (!entryTitle.trim() || locked) return;
        add({ id: crypto.randomUUID(), kind: 'entry', title: entryTitle.trim() });
        setEntryTitle('');
      }}>
        <Input aria-label="新条目名称" placeholder="输入人物、地点或设定名称…" value={entryTitle} maxLength={120} disabled={locked}
          onChange={event => setEntryTitle(event.target.value)} />
        <Button type="submit" variant="outline" size="sm" disabled={locked || !entryTitle.trim()}><Plus />添加条目</Button>
      </form>}
    </div>
    <Dialog open={active && Boolean(dialog)} onOpenChange={value => { if (!value) close(); }}>
      <DialogContent className="draft-edit-dialog" onCloseAutoFocus={event => {
        event.preventDefault();
        if (trigger.current?.getClientRects().length) trigger.current.focus();
      }}>
        <DialogHeader>
          <DialogTitle>{dialog === 'fields' ? '管理字段' : '编辑条目与关系'}</DialogTitle>
          <DialogDescription>{dialog === 'fields' ? '设置这个世界的字段。改动随草案一起保存。' : '修改名称或连接两个条目。改动随草案一起保存。'}</DialogDescription>
        </DialogHeader>
        {dialog === 'fields' ? <DraftFieldsForm definitions={definitions} staged={structure.fields} worldId={worldId}
          cancel={close} apply={field => {
            change({ ...structure, fields: [...structure.fields.filter(item => item.id !== field.id), field] });
            close();
          }} /> : <>
          <SettingsSelect label="要编辑的内容" value={selection} onChange={setSelection} options={[
            { value: '', label: '选择条目或关系' }, ...rows.map(row => ({ value: row.id, label: row.title + ' · ' + typeLabel(row) })),
            { value: newRelation, label: '添加关系' },
          ]} />
          {selection ? <DraftItemEditor key={selection} worldId={worldId}
            row={rows.find(item => item.id === selection)} staged={structure.items.find(item => item.id === selection)}
            update={structure.updates[selection]} options={rows.filter(item => item.kind === 'entry' && !item.relationDefinition)}
            cancel={close} apply={(item, update) => {
              if (update) {
                const updates = { ...structure.updates };
                if (update.changes.length) updates[item.id] = update;
                else delete updates[item.id];
                change({ ...structure, updates });
              } else change({ ...structure, items: [...structure.items.filter(row => row.id !== item.id), item] });
              close();
            }} /> : <DialogFooter><Button variant="ghost" onClick={close}>取消</Button>
              <Button variant="outline" onClick={() => setSelection(newRelation)}><Plus />添加关系</Button></DialogFooter>}
        </>}
      </DialogContent>
    </Dialog>
  </section>;
}

function DraftItemEditor({ worldId, row, staged, update, options, cancel, apply }: {
  worldId: string; row?: Row; staged?: DraftStructureItem; update?: DraftStructureChanges['updates'][string];
  options: Row[]; cancel(): void; apply(item: DraftStructureItem, changes?: DraftStructureChanges['updates'][string]): void;
}) {
  const remote = useWorkspaceRead(row && !staged ? row.id : '', () => api.entry(worldId, row!.id));
  if (row && !staged && !remote.data) return <ReadStatus {...remote} />;
  return <DraftItemFields row={row} staged={staged} detail={remote.data} update={update} options={options} cancel={cancel} apply={apply} />;
}

function DraftItemFields({ row, staged, detail, update, options, cancel, apply }: {
  row?: Row; staged?: DraftStructureItem; detail?: EntryDetail; update?: DraftStructureChanges['updates'][string];
  options: Row[]; cancel(): void; apply(item: DraftStructureItem, changes?: DraftStructureChanges['updates'][string]): void;
}) {
  const kind = row?.kind === 'entry' ? 'entry' : 'relation';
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
  return <form className="draft-quick-form" onSubmit={event => {
    event.preventDefault();
    if (missing) return;
    const name = title.trim();
    const id = row?.id ?? crypto.randomUUID();
    const item: DraftStructureItem = kind === 'entry' ? { id, title: name, kind } : { id, title: name, kind, source, target };
    if (!detail) { apply(item); return; }
    const state = workspaceState(detail);
    const renamed = name === titleOf(state, detail.object) ? { changes: [], set: {}, unset: [] } : renameObject(state, detail.object, name);
    const endpoints = canConnect && (source !== ends?.[0]?.[0] || target !== ends?.[1]?.[0]) ? { source, target } : undefined;
    const refs: Record<string, unknown[]> = {};
    if (endpoints && source !== ends?.[0]?.[0]) refs[sourceFields[0]!.id] = [{ ref: source }];
    if (endpoints && target !== ends?.[1]?.[0]) refs[targetFields[0]!.id] = [{ ref: target }];
    const set = { ...renamed.set, ...refs };
    const changes = Object.keys(set).length || renamed.unset.length
      ? [...renamed.changes, { type: 'object.update' as const, id, set, unset: renamed.unset }] : [];
    apply(item, { title: name, endpoints, observedVersion: Number(detail.object.fields['sys.version']?.[0]), changes });
  }}>
    <label className="wiki-control">{kind === 'entry' ? '条目名称' : '关系名称'}
      <Input value={title} onChange={event => setTitle(event.target.value)} required maxLength={120} />
    </label>
    {canConnect && <>
      <SettingsSelect label="起点" value={source} options={endpointOptions(source)} onChange={setSource} />
      <SettingsSelect label="终点" value={target} options={endpointOptions(target)} onChange={setTarget} />
    </>}
    {kind === 'relation' && detail && !canConnect && <p className="draft-muted">多端点关系可在 Wiki 编辑。</p>}
    <DialogFooter><Button type="button" variant="ghost" onClick={cancel}>取消</Button><Button disabled={missing}>应用到草案</Button></DialogFooter>
  </form>;
}
