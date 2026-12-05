import { useState } from 'react';
import type { Definition, DefinitionInput } from '../../../contracts/workspace.ts';
import type { DraftFieldChange } from '../../../client/wiki.ts';
import { fieldTypeLabels } from '../wiki-field-labels.ts';
import { isDraftEditableField } from './draft-entry-fields.ts';
import { SettingsSelect } from './settings-select.tsx';
import { Button } from './ui/button.tsx';
import { DialogFooter } from './ui/dialog.tsx';
import { Input } from './ui/input.tsx';
import { Textarea } from './ui/textarea.tsx';

export function DraftFieldsForm({ definitions, staged, worldId, saving, cancel, apply }: {
  definitions: Definition[]; staged: DraftFieldChange[]; worldId: string;
  saving: boolean; cancel(): void; apply(field: DraftFieldChange): void;
}) {
  const [selected, setSelected] = useState('');
  const fields = [...new Map([...definitions.filter(field => field.scope === worldId), ...staged]
    .map(field => [field.id, field])).values()].filter(isDraftEditableField);
  return <>
    <SettingsSelect label="字段" value={selected} onChange={setSelected} disabled={saving} options={[
      { value: '', label: '新建字段' },
      ...fields.map(field => ({ value: field.id, label: field.name + ' · ' + fieldTypeLabels[field.type] })),
    ]} />
    <FieldEditor key={selected} worldId={worldId} initial={fields.find(field => field.id === selected)}
      current={definitions.find(field => field.id === selected)} saving={saving} cancel={cancel} apply={apply} />
  </>;
}

const starterTypes = ['text', 'number', 'boolean', 'link', 'reference'] as const;
function FieldEditor({ initial, current, worldId, saving, cancel, apply }: {
  initial?: DraftFieldChange; current?: Definition; worldId: string; saving: boolean; cancel(): void; apply(field: DraftFieldChange): void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<DefinitionInput['type']>(initial?.type ?? 'text');
  const [comment, setComment] = useState(initial?.comment ?? '');
  const [currentAtOpen] = useState(current);
  return <form className="draft-quick-form" onSubmit={event => {
    event.preventDefault();
    if (!name.trim() || saving) return;
    const base = currentAtOpen ?? initial;
    const field = base ? { id: base.id, scope: base.scope, type: base.type, marks: base.marks, constraints: base.constraints }
      : { id: crypto.randomUUID(), scope: worldId, type, marks: [], constraints: {} };
    apply({ ...field, name: name.trim(), comment: comment.trim() || undefined, observedVersion: currentAtOpen?.version ?? initial?.observedVersion });
  }}>
    <label className="wiki-control">字段名称<Input disabled={saving} required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
    {!initial && <SettingsSelect label="类型" disabled={saving} value={type} onChange={value => setType(value as DefinitionInput['type'])}
      options={starterTypes.map(value => ({ value, label: fieldTypeLabels[value] }))} />}
    <label className="wiki-control">用途说明<Textarea disabled={saving} value={comment} maxLength={500} onChange={event => setComment(event.target.value)} /></label>
    <DialogFooter><Button type="button" variant="ghost" disabled={saving} onClick={cancel}>取消</Button>
      <Button disabled={saving || !name.trim()}>{saving ? '保存中…' : '保存到草案'}</Button></DialogFooter>
  </form>;
}
