import type { AgentTask, Decision, Protection } from '../../contracts/collaboration.ts';
import type { Change, ContentObject, WorkspaceCommand, WorkspaceState } from '../../contracts/workspace.ts';
import { bodyRefs, editWorld, resourceText, textResourceKind, titleOf } from '../../client/wiki.ts';
import { canonical } from '../core/model.ts';
import { AppError } from '../core/errors.ts';
import type { WorkspaceRepository } from './workspace.ts';
import { creationCommand } from './creation-structure.ts';

function stale(): never {
  throw new AppError('VERSION_CONFLICT', '依据、权限或结构已变化，请核对最新版本后重新准备。', 409);
}

// Rewind catalog rows only. Resource versions are immutable and resolved by the
// exact historical pins. A gap in history must never fall back to current values.
export function proposalState(repo: WorkspaceRepository, state: WorkspaceState, base?: number): WorkspaceState {
  if (base === state.revision) return state;
  if (!base || base > state.revision) stale();
  const records = repo.history().filter(r => r.revision > base);
  if (records.length !== state.revision - base) stale();
  function original<T extends { id: string }>(collection: 'worlds' | 'definitions' | 'objects' | 'resources', rows: T[]) {
    const version = new Map(rows.map(r => [r.id, r]));
    for (const record of records) for (const d of record.changes) {
      if (d.collection !== collection) continue;
      if (d.before === null) version.delete(d.id);
      else version.set(d.id, d.before as T);
    }
    return [...version.values()];
  }
  return { revision: base, worlds: original('worlds', state.worlds), objects: original('objects', state.objects),
    definitions: original('definitions', state.definitions), resources: original('resources', state.resources),
    resourceVersions: state.resourceVersions };
}

export function compare(repo: WorkspaceRepository, task: AgentTask, protections: Protection[], decisions?: Decision[]) {
  const state = repo.read(false);
  const world = task.command?.worldId ?? task.conversation?.worldId;
  if (!world || task.checkEdit || task.wikiEdit) stale();
  repo.queries.assertEditableWorld(world);
  const reply = task.conversation?.reply;
  const base = task.command?.baseRevision ?? reply?.basedOnRevision;
  if (base === undefined || base >= state.revision || base < 1) stale();
  const records = repo.history().filter(r => r.revision > base);
  if (records.length !== state.revision - base) stale();
  const differences = records.flatMap(r => r.changes);
  const changed = new Set(differences.map(d => d.id));
  const fields: NonNullable<AgentTask['comparison']>['fields'] = [];
  const resolution: string[] = [];
  const blocked = (id: string, field?: string) => protections.some(p => p.enabled &&
    (p.target.id === id || p.target.id === field && (!p.target.objectId || p.target.objectId === id)));
  function decide(key: string, label: string, before: unknown[], current: unknown[], proposed: unknown[]) {
    fields.push({ key, label, before, current, proposed });
    if (!decisions) return current;
    const pick = decisions.find(d => d.key === key);
    if (!pick) stale();
    resolution.push(label + ' · ' + ({ current: '保留当前', proposed: '采用建议', manual: '手动合并' })[pick.choice]);
    if (pick.choice === 'manual') {
      if (!pick.value) stale();
      return pick.value;
    }
    return pick.choice === 'current' ? current : proposed;
  }
  let command: WorkspaceCommand | undefined;
  const op = crypto.randomUUID();
  const blueprint = reply?.blueprint;
  if (task.conversation && !task.adoption && reply && blueprint && !reply.reviewNotes?.length && !reply.batchCount) {
    const root = state.objects.find(o => o.id === world)!;
    const file = bodyRefs(state,root)[0];
    const baseline = task.creationBaseline;
    if (baseline === undefined || blocked(world) || file && blocked(file.resource, file.fieldId)) stale();
    if (task.reads.some(t => changed.has(t.id) && t.id !== world && t.id !== baseline?.resourceId)) stale();
    if (differences.some(d => d.collection === 'definitions')) stale();
    const read = (id:string, version:number) => {
      const saved = repo.queries.resourceVersion(world,id,version);
      const path = state.resources.find(r=>r.id===id && r.worldId===world)?.path;
      if (!path || saved.chunked || !textResourceKind(path,saved.mime)) stale();
      return resourceText({ ...state, resourceVersions:[saved] },id,version);
    };
    if (baseline && (!file || file.resource !== baseline.resourceId)) stale();
    const before = baseline ? read(baseline.resourceId,baseline.version) : '';
    const current = file ? read(file.resource,file.version) : '';
    if (file && state.resources.find(r=>r.id===file.resource)?.version !== file.version) stale();
    const selected = decide('blueprint','世界蓝图',[before],[current],[blueprint]);
    if (selected.length !== 1 || typeof selected[0] !== 'string' || !selected[0].trim() || selected[0].length > 64000) {
      if (decisions?.[0]?.choice !== 'current' && decisions) stale();
    }
    if (decisions) command = creationCommand(state,world,op,{...reply,basedOnRevision:state.revision,
      blueprint: selected[0] === current ? undefined : String(selected[0]) },task.reads);
  } else {
    if (!task.command) stale();
    const changes: Change[] = [];
    const remaining = [...task.command.changes];
    const edits = new Set(remaining.flatMap(c=>c.type==='object.update'?[c.id]:[]));
    const newDefinitions = new Map(remaining.flatMap(c=>c.type==='definition.put' ? [[c.definition.id,c.definition] as const] : []));
    if (task.adoption) {
      const existing = reply?.structure?.entries.filter(e => e.existingId) ?? [];
      for (const entry of existing) {
        const object = state.objects.find(o => o.id === entry.existingId && o.worldId === world);
        if (!object || titleOf(state,object) !== entry.title) stale();
      }
      if (differences.some(d => d.collection === 'definitions' &&
        [world,'global'].includes(((d.before ?? d.after) as {scope:string}).scope))) stale();
      const original = differences.filter(d=>d.collection==='objects' && d.id===world).at(-1)?.before as ContentObject | undefined;
      const root = state.objects.find(o=>o.id===world)!;
      const ref = bodyRefs(state,original ?? root)[0];
      const currentRef = bodyRefs(state,root)[0];
      if (ref && edits.has(world)) {
        const resource = remaining.find(c=>c.type==='resource.put' && c.id===ref.resource);
        if (resource?.type !== 'resource.put' || currentRef?.resource !== ref.resource ||
          currentRef.fieldId !== ref.fieldId || blocked(world,ref.fieldId) || blocked(ref.resource)) stale();
        const file = state.resources.find(r=>r.id===ref.resource && r.worldId===world);
        if (!file || file.version !== currentRef.version || file.path !== resource.path) stale();
        const read = (version:number) => {
          const saved = repo.queries.resourceVersion(world,file.id,version);
          if (saved.chunked || !textResourceKind(file.path,saved.mime)) stale();
          return resourceText({...state,resourceVersions:[saved]},file.id,version);
        };
        const before = read(ref.version), now = read(currentRef.version);
        const proposed = Buffer.from(resource.content,'base64').toString('utf8');
        const next = proposed === before || proposed === now ? now : before === now ? proposed
          : decide('blueprint','世界蓝图',[before],[now],[proposed])[0];
        if (next !== now) {
          if (typeof next !== 'string' || !next.trim() || next.length>64000) stale();
          changes.push(...editWorld(state,root,'',next,false,true,false).changes);
        }
        edits.add(ref.resource);
        remaining.splice(remaining.indexOf(resource),1);
        remaining.splice(remaining.findIndex(c=>c.type==='object.update' && c.id===world),1);
      }
    }
    if (task.reads.some(t=>changed.has(t.objectId ?? t.id) && !edits.has(t.objectId ?? t.id))) stale();
    for (const item of remaining) {
      if (item.type !== 'object.update') {
        if (item.type === 'definition.put' && item.definition.scope === world && !changed.has(item.definition.id) &&
            !state.definitions.some(d=>d.id===item.definition.id || d.scope===world && d.name===item.definition.name)) { changes.push(item); continue; }
        if ((item.type !== 'object.create' && item.type !== 'resource.put') || item.worldId !== world || changed.has(item.id)) stale();
        if (item.type === 'object.create' && Object.keys(item.fields).some(f=>changed.has(f))) stale();
        if (item.type === 'resource.put' && state.resources.some(r=>r.id===item.id)) stale();
        changes.push(item);
        continue;
      }
      const current = state.objects.find(o=>o.id===item.id && o.worldId===world);
      if (!current) stale();
      const history = differences.filter(d=>d.collection==='objects' && d.id===item.id);
      if (history.some(d=>!d.before || !d.after)) stale();
      const original = (history.at(-1)?.before ?? current) as ContentObject;
      const set: Record<string,unknown[]> = {}, unset:string[] = [];
      for (const field of new Set([...Object.keys(item.set ?? {}), ...item.unset ?? []])) {
        const definition = state.definitions.find(d=>d.id===field) ?? newDefinitions.get(field);
        if (!definition || definition.system || changed.has(field) || definition.scope !== world && definition.scope !== 'global' ||
          definition.marks.some(m=>['source','target','relation-type','relation-definition','relation-fields'].includes(m))) stale();
        const before = original.fields[field] ?? [], now = current.fields[field] ?? [];
        let next = item.set?.[field] ?? [];
        if (canonical(next) === canonical(before) || canonical(next) === canonical(now)) continue;
        if (['link','reference','resource','json'].includes(definition.type)) stale();
        if (canonical(before) !== canonical(now)) {
          if (blocked(item.id,field)) stale();
          next = decide(item.id+'/'+field,definition.name,before,now,next);
        }
        if (canonical(next) !== canonical(now)) {
          if (next.length) set[field] = next;
          else unset.push(field);
        }
      }
      if (Object.keys(set).length || unset.length) changes.push({type:'object.update',id:item.id,set,unset});
    }
    if (changes.length) command = { operationId:op,worldId:world,baseRevision:state.revision,changes };
  }
  if (decisions && fields.length !== decisions.length) stale();
  if (!fields.length) resolution.push('已复核原修订 '+base+' 至 '+state.revision+'，保留无关字段改动');
  return {fields,revision:state.revision,command,resolution};
}

export function comparison(repo:WorkspaceRepository,task:AgentTask,protections:Protection[]) {
  if (task.status !== 'conflict') return task;
  try {
    const {fields,revision}=compare(repo,task,protections);
    if (fields.length) return {...task,comparison:{fields,revision}};
  } catch(error) { if (!(error instanceof AppError)) throw error; }
  return task;
}
