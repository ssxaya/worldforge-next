import { useState } from 'react';
import type { Definition, DefinitionInput } from '../../../contracts/workspace.ts';
import type { DraftFieldChange } from '../../../client/wiki.ts';
import { fieldTypeLabels } from '../wiki-field-labels.ts';
import { SettingsSelect } from './settings-select.tsx';
import { Button } from './ui/button.tsx';
import { DialogFooter } from './ui/dialog.tsx';
import { Input } from './ui/input.tsx';
import { Textarea } from './ui/textarea.tsx';

export function DraftFieldsForm({ definitions, staged, worldId, cancel, apply }: {
  definitions: Definition[]; staged: DraftFieldChange[]; worldId: string;
  cancel(): void; apply(field: DraftFieldChange): void;
}) {
  const [selected, setSelected] = useState('');
  const fields = [...new Map([...definitions.filter(field => field.scope === worldId && !field.system), ...staged]
    .map(field => [field.id, field])).values()];
  return <>
    <SettingsSelect label="字段" value={selected} onChange={setSelected} options={[
      { value: '', label: '新建字段' },
      ...fields.map(field => ({ value: field.id, label: field.name + ' · ' + fieldTypeLabels[field.type] })),
    ]} />
    <FieldEditor key={selected} worldId={worldId} initial={fields.find(field => field.id === selected)}
      current={definitions.find(field => field.id === selected)} cancel={cancel} apply={apply} />
  </>;
}

const starterTypes = ['text', 'number', 'boolean', 'link', 'reference'] as const;
function FieldEditor({ initial, current, worldId, cancel, apply }: {
  initial?: DraftFieldChange; current?: Definition; worldId: string; cancel(): void; apply(field: DraftFieldChange): void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<DefinitionInput['type']>(initial?.type ?? 'text');
  const [comment, setComment] = useState(initial?.comment ?? '');
  const [currentAtOpen] = useState(current);
  return <form className="draft-quick-form" onSubmit={event => {
    event.preventDefault();
    if (!name.trim()) return;
    const base = currentAtOpen ?? initial;
    const field = base ? { id: base.id, scope: base.scope, type: base.type, marks: base.marks, constraints: base.constraints }
      : { id: crypto.randomUUID(), scope: worldId, type, marks: [], constraints: {} };
    apply({ ...field, name: name.trim(), comment: comment.trim() || undefined, observedVersion: currentAtOpen?.version ?? initial?.observedVersion });
  }}>
    <label className="wiki-control">字段名称<Input required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
    {!initial && <SettingsSelect label="类型" value={type} onChange={value => setType(value as DefinitionInput['type'])}
      options={starterTypes.map(value => ({ value, label: fieldTypeLabels[value] }))} />}
    <label className="wiki-control">用途说明<Textarea value={comment} maxLength={500} onChange={event => setComment(event.target.value)} /></label>
    <DialogFooter><Button type="button" variant="ghost" onClick={cancel}>取消</Button><Button disabled={!name.trim()}>应用到草案</Button></DialogFooter>
  </form>;
}
