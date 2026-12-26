import type { Change, ContentObject, Definition } from '../../contracts/workspace.ts';
import { canonicalValue } from '../../contracts/field-values.ts';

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

export function changesHierarchy(d: Definition, original: ContentObject, fields: ContentObject['fields']) {
  return (d.marks.includes('navigation') || d.marks.includes('navigation-folder')) &&
    canonicalValue(original.fields[d.id]) !== canonicalValue(fields[d.id]);
}

export function editScope(definitions: Definition[], candidates: { original: ContentObject; fields: ContentObject['fields'] }[]): { full: 'relation'|'unique' } | { worldKeys: string[] } {
  if (definitions.some(d => affectsRelations(d) ||
    candidates.some(({original,fields}) => changesHierarchy(d,original,fields)))) return { full: 'relation' };
  const worldKeys: string[] = [];
  for (const d of definitions) {
    if (!d.constraints.unique) continue;
    // Wiki submits all present fields even if the user only edited the title.
    if (d.constraints.unique !== 'world' || candidates.some(({ original, fields }) =>
      canonicalValue(original.fields[d.id]) !== canonicalValue(fields[d.id]))) return { full: 'unique' };
    worldKeys.push(d.id);
  }
  return { worldKeys };
}
