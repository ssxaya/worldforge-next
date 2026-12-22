import type { Change, ContentObject, Definition } from '../../contracts/workspace.ts';

export type ObjectEdit = Extract<Change, { type: 'object.update' }>;

export function editedFields(original: ContentObject, edit: ObjectEdit) {
  const fields = { ...original.fields, ...edit.set };
  for (const id of edit.unset ?? []) delete fields[id];
  return fields;
}

// Removed fields can still change relation semantics, even when no references survive.
export function affectedFields(original: ContentObject, edit: ObjectEdit) {
  return new Set([...Object.keys(original.fields), ...Object.keys(edit.set ?? {}), ...(edit.unset ?? [])]);
}

const relationMarks = new Set(['relation-definition', 'relation-fields', 'relation-type', 'source', 'target']);
export function affectsRelations(definition: Definition) {
  return definition.marks.some(mark => relationMarks.has(mark));
}

export function editScope(definitions: Definition[], edits: ObjectEdit[]): { full: 'relation'|'unique' } | { worldKeys: string[] } {
  if (definitions.some(affectsRelations)) return { full: 'relation' };
  const worldKeys: string[] = [];
  for (const d of definitions) {
    if (!d.constraints.unique) continue;
    if (d.constraints.unique !== 'world' || edits.some(edit =>
      Object.hasOwn(edit.set ?? {}, d.id) || edit.unset?.includes(d.id))) return { full: 'unique' };
    worldKeys.push(d.id);
  }
  return { worldKeys };
}
