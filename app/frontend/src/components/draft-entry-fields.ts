import { canonicalValue } from '../../../contracts/field-values.ts';
import type { ContentObject, Definition } from '../../../contracts/workspace.ts';
import type { DirectoryEntry, EntryDetail } from '../../../contracts/workspace-read.ts';
import type { DraftFieldChange, DraftStructureUpdate } from '../../../client/wiki.ts';
import { writableFields } from '../WikiFields.tsx';
import { workspaceState } from '../workspace-data.ts';

const workflowMarks = new Set(['title', 'body', 'navigation', 'navigation-folder', 'world-status', 'source', 'target',
  'relation-definition', 'relation-fields', 'relation-type']);

export function isDraftEditableField(field: Pick<Definition, 'marks' | 'system'>) {
  return !field.system && !field.marks.some(mark => workflowMarks.has(mark));
}

export function draftEntryFields(worldId: string, id: string, entries: DirectoryEntry[], root: EntryDetail | undefined,
  detail: EntryDetail | undefined, definitions: DraftFieldChange[], staged: Record<string, unknown[]> | undefined, update: DraftStructureUpdate | undefined) {
  const object: ContentObject = detail?.object ?? { id, worldId, fields: { 'sys.kind': ['entry'], ...staged } };
  const current = detail ?? root;
  const state = workspaceState({
    revision: current?.revision ?? 0, object, definitions: current?.definitions ?? [],
    resources: current?.resources ?? [], linked: current?.linked ?? [], versions: current?.versions ?? [],
  }, entries);
  const merged = new Map(state.definitions.map(field => [field.id, field]));
  for (const { observedVersion, ...definition } of definitions) {
    const field: Definition = { ...definition, version: observedVersion ?? 0 };
    merged.set(field.id, field);
  }
  state.definitions = [...merged.values()];
  const quickFields = new Set(state.definitions.filter(isDraftEditableField).map(field => field.id));
  const editable = (values: Record<string, unknown[]>) => Object.fromEntries(Object.entries(values).filter(([key]) => quickFields.has(key)));
  const stored = editable(object.fields);
  const displayed = { ...stored };
  for (const change of update?.changes ?? []) {
    if (change.type !== 'object.update') continue;
    Object.assign(displayed, editable(change.set ?? {}));
    for (const key of change.unset ?? []) delete displayed[key];
  }
  return { state, object, quickFields, stored, initial: writableFields(state, { ...object, fields: displayed }) };
}

export function draftFieldChanges(original: Record<string, unknown[]>, next: Record<string, unknown[]>) {
  return {
    set: Object.fromEntries(Object.entries(next).filter(([id, values]) => canonicalValue(original[id]) !== canonicalValue(values))),
    unset: Object.keys(original).filter(id => !Object.hasOwn(next, id)),
  };
}

export function draftFieldVersions(definitions: Definition[], ids: string[]) {
  const touched = new Set(ids);
  return Object.fromEntries(definitions.filter(field => touched.has(field.id) && field.version > 0).map(field => [field.id, field.version]));
}
