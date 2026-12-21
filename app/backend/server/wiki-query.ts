import { promptText } from './prompts.ts';
import { z } from 'zod';
import { kindOf, titleOf, valuesFor } from '../../client/wiki.ts';
import type { Target } from '../../contracts/collaboration.ts';
import { relationTypeId } from '../../contracts/relations.ts';
import type { ContentObject, Definition, WorkspaceState } from '../../contracts/workspace.ts';
import { objectVersion } from '../core/model.ts';

const cursor = z.int().nonnegative();
export const makeWikiQueryInput = () => z.strictObject({
  query: z.string().trim().max(160).describe(promptText('wiki.query','query10_0')),
  id: z.uuid().nullable(),
  fields: z.array(z.strictObject({
    name: z.string().trim().min(1).max(160).describe(promptText('wiki.query','query13_0')),
    value: z.union([z.string().max(1000), z.number(), z.boolean()]),
  })).max(20),
  locationId: z.uuid().nullable(),
  relation: z.strictObject({
    name: z.string().trim().min(1).max(160), otherId:z.uuid(), direction:z.enum(['in','out']),
  }).nullable().describe(promptText('wiki.query','query19_0')),
  source: z.strictObject({ resourceId:z.uuid(), version:z.int().positive() }).nullable(),
  offset: cursor.describe(promptText('wiki.query','query21_0')),
  detailOffset: cursor.nullable().describe(promptText('wiki.query','query22_0')),
});

type Reads = Map<string,Target>;
type Item = { row:ContentObject; title:string; reads:Reads };
const addReads = (to:Reads, from:Reads) => from.forEach((t,key) => to.set(key,t));
export const wikiQueryInput = makeWikiQueryInput();
const alias = /别名|别称|曾用名|原名|旧名|化名|昵称|绰号|外号|alias/i;

/** Work against a single revision. Probing visibility never requests a grant or
 * publishes a count. Only the delivered rows and their dependencies become reads. */
export function queryWiki(state:WorkspaceState, worldId:string, input:z.infer<typeof wikiQueryInput>,
  allowed:(target:Target)=>boolean) {
  const defs = new Map(state.definitions.filter(d => !d.system && (d.scope === worldId || d.scope === 'global') &&
    allowed({kind:'definition',id:d.id})).map(d => [d.id,d]));
  const hiddenEnds = state.definitions.filter(d => !defs.has(d.id) &&
    (d.marks.includes('source') || d.marks.includes('target')));
  const resources = new Set(state.resources.filter(r => r.worldId === worldId).map(r => r.id));
  const items = new Map<string,Item>();
  for (const row of state.objects) {
    if (row.worldId !== worldId || !allowed({kind:'object',id:row.id})) continue;
    if (kindOf(row) === 'relation' && hiddenEnds.some(d => row.fields[d.id]?.length)) continue;
    const reads:Reads = new Map([[row.id,{kind:'object',id:row.id}]]);
    const fields:ContentObject['fields'] = { 'sys.kind':[kindOf(row)], 'sys.version':[objectVersion(row)] };
    for (const [key,values] of Object.entries(row.fields)) {
      const d = defs.get(key);
      if (!d) continue;
      if (d.marks.includes('title')) reads.set(key,{kind:'definition',id:key});
      fields[key] = values;
    }
    const projected = { ...row, fields };
    items.set(row.id, {row:projected, title:titleOf(state,projected), reads});
  }

  // A multi-endpoint relation is indivisible. Exclude it and relations that
  // refer to it if any endpoint or endpoint definition is unavailable.
  let changed;
  do {
    changed = false;
    for (const [id,{row}] of items) {
      if (kindOf(row) !== 'relation') continue;
      const valid = (['source','target'] as const).every(mark => {
        const values = valuesFor(state,row,mark) as {ref:string}[];
        return values.length && values.every(v => items.has(v.ref));
      });
      if (!valid) { items.delete(id); changed = true; }
    }
  } while (changed);

  function visibleValue(d:Definition, value:unknown):boolean {
    if (d.type === 'reference') return items.has((value as {ref:string}).ref);
    if (d.type === 'resource') {
      const id = (value as {resource:string}).resource;
      return resources.has(id) && allowed({kind:'resource',id});
    }
    if (d.marks.includes('relation-fields')) {
      const config = value as {fieldId:string;defaults?:unknown[]};
      const field = defs.get(config.fieldId);
      return !!field && !field.marks.includes('relation-fields') && (config.defaults ?? []).every(v => visibleValue(field,v));
    }
    return true;
  }
  for (const {row} of items.values()) {
    for (const [key,values] of Object.entries(row.fields)) {
      const d = defs.get(key);
      if (!d) continue;
      if (!values.every(v => visibleValue(d,v))) delete row.fields[key];
    }
  }
  function record(reads:Reads,d:Definition,values:unknown[]) {
    reads.set(d.id,{kind:'definition',id:d.id});
    for (const value of values) {
      if (d.type === 'reference') addReads(reads,items.get((value as {ref:string}).ref)!.reads);
      if (d.type === 'resource') {
        const id = (value as {resource:string}).resource;
        reads.set(id,{kind:'resource',id});
      }
      if (d.marks.includes('relation-fields')) {
        const config = value as {fieldId:string;defaults?:unknown[]};
        record(reads,defs.get(config.fieldId)!,config.defaults ?? []);
      }
    }
  }
  const relations = [...items.values()].filter(item => kindOf(item.row) === 'relation').map(item => {
    const ends = (mark:'source'|'target') => (valuesFor(state,item.row,mark) as {ref:string}[]).map(v => v.ref);
    for (const [key,values] of Object.entries(item.row.fields)) {
      const d = defs.get(key);
      if (d?.marks.some(mark => mark === 'source' || mark === 'target' || mark === 'relation-type')) record(item.reads,d,values);
    }
    const type = relationTypeId(state,item.row);
    return {item, from:ends('source'), to:ends('target'), type:type && items.get(type)?.title};
  });

  const keyword = input.query.toLowerCase();
  function match(item:Item) {
    const {row,title} = item;
    if (input.id && row.id !== input.id) return;
    const reads = new Map(item.reads);
    function has(test:(d:Definition,values:unknown[])=>boolean) {
      for (const [key,values] of Object.entries(row.fields)) {
        const d = defs.get(key);
        if (d && test(d,values)) { record(reads,d,values); return true; }
      }
      return false;
    }
    if (keyword && !title.toLowerCase().includes(keyword) &&
        !has((d,vs) => alias.test(d.name) && vs.some(v => typeof v === 'string' && v.toLowerCase().includes(keyword)))) return;
    if (!input.fields.every(f => has((d,vs) => (d.id === f.name || d.name === f.name) && vs.includes(f.value)))) return;
    if (input.locationId && !has((d,vs) => d.marks.includes('navigation') &&
      vs.some(v => (v as {ref:string}).ref === input.locationId))) return;
    const {source,relation} = input;
    if (source && !has((d,vs) => d.type === 'resource' && vs.some(v => v && typeof v === 'object' &&
        'resource' in v && v.resource === source.resourceId && 'version' in v && v.version === source.version))) return;
    if (relation) {
      const [from,to] = relation.direction === 'out' ? [row.id,relation.otherId] : [relation.otherId,row.id];
      const edge = relations.find(e => (e.item.title === relation.name || e.type === relation.name) &&
        e.from.includes(from) && e.to.includes(to));
      if (!edge) return;
      addReads(reads,edge.item.reads);
    }
    return {row,title,reads};
  }
  const detail = input.detailOffset;
  const offset = detail === null ? input.offset : 0;
  const hits = detail !== null && !input.id ? [] : [...items.values()].flatMap(item => match(item) ?? [])
    .sort((a,b) => Number(b.title.toLowerCase() === keyword) - Number(a.title.toLowerCase() === keyword) ||
      a.title.localeCompare(b.title,'zh-CN') || a.row.id.localeCompare(b.row.id));
  const page = hits.slice(offset,offset + 4);
  const reads:Reads = new Map();
  for (const item of page) addReads(reads,item.reads);
  let next = hits.length > offset + page.length ? offset + page.length : null;
  let details;
  const row = page[0]?.row;
  if (row && detail !== null) {
    const fields = Object.entries(row.fields).flatMap(([key,values]) => {
      const d = defs.get(key);
      if (!d) return [];
      record(reads,d,values);
      return [{...d,values}];
    });
    const links = relations.filter(e => e.from.includes(row.id) || e.to.includes(row.id)).map(e => {
      addReads(reads,e.item.reads);
      return {id:e.item.row.id,title:e.item.title,type:e.type,from:e.from,to:e.to,version:objectVersion(e.item.row)};
    });
    const json = JSON.stringify({kind:kindOf(row),fields,relations:links});
    let end = detail + 4000;
    if (/[\uD800-\uDBFF]/.test(json.charAt(end-1))) end--;
    next = end < json.length ? end : null;
    details = {id:row.id,version:objectVersion(row),offset:detail,text:json.slice(detail,end)};
  }
  // Expand transitive references, including cycles, once per object for rechecks.
  for (const target of reads.values()) if (target.kind === 'object') addReads(reads,items.get(target.id)!.reads);
  return {rows:page.map(item => item.row), next, details, partial:false, reads:[...reads.values()]};
}
