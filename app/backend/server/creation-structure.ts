import { bodyRefs, editWorld, encodeText, newObject, textResourceKind } from '../../client/wiki.ts';
import type { CreationReply } from '../../contracts/creation-chat.ts';
import type { Change, WorkspaceCommand, WorkspaceState } from '../../contracts/workspace.ts';
import { AppError } from '../core/errors.ts';

export function creationCommand(state: WorkspaceState, worldId: string, taskId: string, reply: CreationReply): WorkspaceCommand | undefined {
  const structure = reply.structure;
  if (!reply.blueprint && !structure?.entries.length && !structure?.relations.length) return;
  const root = state.objects.find(item => item.id === worldId && item.worldId === worldId);
  if (!root) throw new AppError('NOT_FOUND', '这个世界已经不存在。', 404);
  if (state.revision !== reply.basedOnRevision) throw new AppError('VERSION_CONFLICT', '草案已更新，请根据最新内容重新生成建议。', 409);
  const body = reply.blueprint && bodyRefs(state, root)[0];
  if (body) {
    const file = state.resources.find(item => item.id === body.resource && item.worldId === worldId);
    const version = state.resourceVersions.find(item => item.id === body.resource && item.version === body.version);
    if (!file || !version || !textResourceKind(file.path, version.mime)) throw new AppError('MODEL_SOURCE_FORMAT', '当前蓝图必须保留原件。', 422);
  }

  const changes: Change[] = reply.blueprint ? editWorld(state, root, '', reply.blueprint, false, true, false).changes : [];
  // Each proposal supplies an independent source and target. A dual-purpose field cannot store both.
  const definitions = state.definitions.filter(field => !(field.marks.includes('source') && field.marks.includes('target')));
  const available = { ...state, definitions, objects: [...state.objects] };
  function append(batch: Change[]) {
    changes.push(...batch);
    for (const change of batch) {
      if (change.type === 'definition.put') {
        const definition = change.definition;
        available.definitions.push({ ...definition, scope: definition.scope ?? worldId, version: 1 });
      }
      if (change.type === 'object.create') {
        available.objects.push({ id: change.id, worldId: change.worldId, fields: { ...change.fields, 'sys.kind': [change.kind] } });
      }
    }
  }
  const ids = new Map<string, string>();
  for (const entry of structure?.entries ?? []) {
    if (ids.has(entry.key)) throw new AppError('MODEL_OUTPUT', '建议中有重复的条目编号。', 422);
    const created = newObject(available, worldId, entry.title, 'entry');
    const object = created.command.changes.find(change => change.type === 'object.create');
    const document = created.command.changes.find(change => change.type === 'resource.put');
    if (document?.type === 'resource.put' && entry.body) document.content = encodeText(entry.body);
    for (const field of entry.fields ?? []) {
      let matching = available.definitions.find(item => item.scope === worldId && item.name === field.name && item.type === 'text' && !item.marks.length && !item.system && !Object.keys(item.constraints).length);
      if (!matching) {
        const definition = { id: crypto.randomUUID(), scope: worldId, name: field.name, type: 'text' as const, marks: [], constraints: {} };
        append([{ type: 'definition.put', definition }]);
        matching = { ...definition, version: 1 };
      }
      if (object?.type === 'object.create') {
        if (matching.id in object.fields) throw new AppError('MODEL_OUTPUT', '同一条目不能有重复的提议字段。', 422);
        object.fields[matching.id] = [field.value];
      }
    }
    append(created.command.changes);
    ids.set(entry.key, created.id);
  }
  for (const relation of structure?.relations ?? []) {
    const source = ids.get(relation.source), target = ids.get(relation.target);
    if (!source || !target) throw new AppError('MODEL_OUTPUT', '建议的关系必须指向同一提议中的条目。', 422);
    append(newObject(available, worldId, relation.title, 'relation', [source], [target]).command.changes);
  }
  return { worldId, operationId: taskId, baseRevision: state.revision, changes };
}
