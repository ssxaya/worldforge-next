import { useState, type Dispatch, type SetStateAction } from 'react';
import { ChevronRight, Plus, X } from 'lucide-react';
import type { ContentObject, Definition, Resource, WorkspaceState } from '../../contracts/workspace.ts';
import type { FileVersions } from '../../contracts/workspace-read.ts';
import { kindOf, titleOf } from '../../client/wiki.ts';
import { isRelationDefinition } from '../../contracts/relations.ts';
import { fieldTypeLabels } from './wiki-field-labels.ts';
import { useWorkspaceRead } from './workspace-data.ts';
import { Button } from './components/ui/button.tsx';
import { Input } from './components/ui/input.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './components/ui/select.tsx';
import { Textarea } from './components/ui/textarea.tsx';

export function formatWikiValue(state: WorkspaceState, d: Definition, value: unknown) {
  if (d.type === 'reference') {
    const target = state.objects.find(o => o.id === (value as { ref?: string })?.ref);
    return target ? titleOf(state, target) : '条目不可用';
  }
  if (d.type === 'boolean') return value ? '是' : '否';
  if (d.type === 'resource') {
    const ref = value as { resource?: string; version?: number };
    const resource = state.resources.find(row => row.id === ref?.resource);
    return resource ? (d.marks.includes('body') ? d.name : resource.path) + ' · v' + ref.version : '资源不可用';
  }
  return String(value);
}

export function writableFields(state: WorkspaceState, object: ContentObject): Record<string, unknown[]> {
  return Object.fromEntries(Object.entries(object.fields).filter(([key]) => !key.startsWith('sys.')).map(([key, values]) => [key, state.definitions.find(d => d.id === key)?.type === 'json' ? values.map(v => JSON.stringify(v, null, 2)) : values]));
}
export function decodeFields(state: WorkspaceState, fields: Record<string, unknown[]>): Record<string, unknown[]> {
  return Object.fromEntries(Object.entries(fields).map(([id, values]) => [id, state.definitions.find(d => d.id === id)?.type === 'json' ? values.map(v => JSON.parse(String(v))) : values]));
}
type LoadVersions = (worldId: string, id: string) => Promise<FileVersions>;

function ResourcePicker({ label, resources, value, change, load }: { label: string; resources: Resource[]; value: unknown; change(value: unknown): void; load: LoadVersions }) {
  const binding = value as { resource?: string; version?: number } | undefined;
  const selected = resources.find(resource => resource.id === binding?.resource);
  const [expanded, setExpanded] = useState(false);
  const versions = useWorkspaceRead(expanded ? selected?.id ?? '' : '', () => load(selected!.worldId, selected!.id));
  const choices = [...new Set([binding?.version, selected?.version, ...versions.data?.versions.map(item => item.version) ?? []].filter((version): version is number => version !== undefined))].sort((a, b) => b - a);
  return <div className="wiki-resource-choice">
    <select aria-label={label + '资源'} value={selected?.id ?? ''} onChange={event => {
      const resource = resources.find(item => item.id === event.target.value);
      if (resource) { setExpanded(true); change({ resource: resource.id, version: resource.version }); }
    }}><option value="" disabled>选择资源</option>{resources.map(resource => <option key={resource.id} value={resource.id}>{resource.path}</option>)}</select>
    <select aria-label={label + '版本'} disabled={!selected} value={selected ? binding?.version ?? '' : ''} onFocus={() => setExpanded(true)} onChange={event => change({ resource: selected!.id, version: Number(event.target.value) })}>
      {!selected && <option value="">选择版本</option>}{choices.map(version => <option key={version} value={version}>v{version}</option>)}
    </select>
    {versions.loading && <small role="status">正在读取版本…</small>}
    {versions.error && <div role="alert">{versions.error} <button type="button" onClick={versions.retry}>重新读取资源版本</button></div>}
  </div>;
}

export function WikiFields({ object, state, fields, setFields, editing, workbench, loadVersions, quickFields, disabled }: {
  object: ContentObject; state: WorkspaceState; fields: Record<string, unknown[]>;
  setFields: Dispatch<SetStateAction<Record<string, unknown[]>>>; editing: boolean;
  workbench?: boolean; loadVersions?: LoadVersions; quickFields?: ReadonlySet<string>; disabled?: boolean;
}) {
  const [attach, setAttach] = useState('');
  const definitions = state.definitions.filter(d => !d.system && (d.scope === 'global' || d.scope === object.worldId) && (!quickFields || quickFields.has(d.id)));
  const available = definitions.filter(d => !(d.id in fields));
  const canAttach = available.some(field => field.id === attach);
  const set = (id: string, index: number, value: unknown) => setFields(current => ({ ...current, [id]: current[id]!.map((v, i) => i === index ? value : v) }));
  const input = (d: Definition, value: unknown, index: number) => {
    const label = `${d.name} 第${index + 1}项`;
    if (d.type === 'boolean') return <input aria-label={label} type="checkbox" checked={value === true} onChange={e => set(d.id, index, e.target.checked)} />;
    if (d.type === 'choice') return <select aria-label={label} value={String(value)} onChange={e => set(d.id, index, e.target.value)}><option value="">请选择</option>{d.constraints.options?.map(o => <option key={o}>{o}</option>)}</select>;
    if (d.type === 'reference') {
      const targets = state.objects.filter(target => (!d.constraints.sameWorld || target.worldId === object.worldId)
        && (!d.constraints.targetKinds || d.constraints.targetKinds.includes(kindOf(target)))
        && (!d.marks.includes('relation-type') || isRelationDefinition(state, target)));
      return <select aria-label={label} value={(value as { ref?: string })?.ref ?? ''} onChange={e => set(d.id, index, { ref: e.target.value })}>
        <option value="">选择对象</option>{targets.map(target => <option key={target.id} value={target.id}>{titleOf(state, target)} · {target.id.slice(0, 8)}</option>)}
      </select>;
    }
    if (d.type === 'resource' && loadVersions) return <ResourcePicker label={label} resources={state.resources.filter(resource => !d.constraints.sameWorld || resource.worldId === object.worldId)} value={value} change={next => set(d.id, index, next)} load={loadVersions} />;
    if (d.type === 'resource') return <select aria-label={label} value={value && typeof value === 'object' && 'resource' in value ? `${value.resource}:${'version' in value ? value.version : ''}` : ''} onChange={e => { const [resource, version] = e.target.value.split(':'); set(d.id, index, { resource, version: Number(version) }); }}><option value="">选择资源版本</option>{state.resourceVersions.filter(v => state.resources.some(r => r.id === v.id && (!d.constraints.sameWorld || r.worldId === object.worldId))).map(v => <option key={`${v.id}:${v.version}`} value={`${v.id}:${v.version}`}>{state.resources.find(r => r.id === v.id)?.path} · v{v.version}</option>)}</select>;
    if (d.type === 'json') return <Textarea className="font-mono" aria-label={label} value={String(value)} onChange={e => set(d.id, index, e.target.value)} />;
    return <Input aria-label={label} type={d.type === 'number' ? 'number' : 'text'} step={d.type === 'number' ? 'any' : undefined}
      value={typeof value === 'string' || typeof value === 'number' ? value : ''} onChange={e => set(d.id, index, d.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)} />;
  };
  const display = (d: Definition, value: unknown) => formatWikiValue(state, d, value);
  const system = <details className="wiki-disclosure">
    <summary>系统维护信息<ChevronRight aria-hidden /></summary>
    <dl className="wiki-disclosure-body property-list">
      {state.definitions.filter(d => d.system && d.id.startsWith('sys.')).flatMap(d => [
        <dt key={d.id + ':name'}>{d.name}</dt>,
        <dd key={d.id + ':value'}>{JSON.stringify(object.fields[d.id]) ?? '—'}</dd>,
      ])}
    </dl>
  </details>;
  if (workbench && !editing) return <section className="workbench-entry-fields" aria-label="条目字段">
    {Object.keys(fields).length === 0 ? <p className="reading-description">暂无字段。</p> : <dl className="property-list">
      {definitions.filter(definition => Object.hasOwn(fields, definition.id)).flatMap(definition => [
        <dt key={definition.id + ':name'}>{definition.name}</dt>,
        <dd key={definition.id + ':value'}>{fields[definition.id]!.map(value => display(definition, value)).join(' · ') || '—'}</dd>,
      ])}
    </dl>}
    {system}
  </section>;
  return <section className="wiki-fields" aria-label="条目字段">
    <h3>字段</h3>
    {Object.entries(fields).map(([id, values]) => {
      const d = state.definitions.find(d => d.id === id); if (!d) return null;
      return <fieldset key={id} className="wiki-field-card">
        <legend>{d.name}</legend>
        <p className="wiki-note">{fieldTypeLabels[d.type]} · {d.scope === 'global' ? '全局' : '当前世界'}</p>
        {values.map((value, index) => <div className="wiki-field-value" key={index}>
          <div className="wiki-field-input">{editing ? input(d, value, index) : <span>{display(d, value)}</span>}</div>
          {editing && <Button type="button" size="icon-sm" variant="ghost" title="移除值" aria-label={`移除${d.name}第${index + 1}项`} onClick={() => setFields(current => ({ ...current, [id]: current[id]!.filter((_, i) => i !== index) }))}><X /></Button>}
        </div>)}
        {editing && <div className="wiki-actions wiki-field-actions">
          <Button type="button" size="sm" variant="outline" onClick={() => setFields(current => ({ ...current, [id]: [...current[id]!, d.type === 'boolean' ? false : d.type === 'number' ? 0 : d.type === 'reference' ? { ref: '' } : d.type === 'resource' ? { resource: '', version: 1 } : d.type === 'json' ? '{}' : d.type === 'choice' ? d.constraints.options?.[0] ?? '' : ''] }))}><Plus />添加值</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setFields(current => { const next = { ...current }; delete next[id]; return next; })}>移除此字段</Button>
        </div>}
      </fieldset>;
    })}
    {editing && (quickFields && !available.length ? <p className="wiki-note">{quickFields.size ? '所有可用字段均已附加。' : '在「管理字段」新建字段后，就可以在这里填写。'}</p>
      : <div className={quickFields ? 'draft-field-attach' : 'wiki-action-row'}>
        {quickFields ? <Select value={canAttach ? attach : ''} disabled={disabled} onValueChange={setAttach}>
          <SelectTrigger aria-label="附加已有字段" className="draft-field-select"><SelectValue placeholder="选择已有字段" /></SelectTrigger>
          <SelectContent position="popper" align="start" className="draft-field-select-menu">
            {available.map(field => <SelectItem key={field.id} value={field.id} textValue={field.name}>
              <span className="draft-field-option-name">{field.name}</span>
              <span className="draft-field-option-scope">{field.scope === 'global' ? '全局' : '本世界'}</span>
            </SelectItem>)}
          </SelectContent>
        </Select> : <select aria-label="附加已有字段" value={attach} onChange={e => setAttach(e.target.value)}>
          <option value="">选择已有字段</option>{available.map(d => <option key={d.id} value={d.id}>{d.name} · {d.scope === 'global' ? '全局' : '本世界'}</option>)}
        </select>}
        <Button type="button" size="sm" variant="outline" disabled={!canAttach || disabled}
          onClick={() => { setFields(current => ({ ...current, [attach]: [] })); setAttach(''); }}>附加字段</Button>
      </div>)}
    {!quickFields && system}
  </section>;
}
