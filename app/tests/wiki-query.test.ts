import assert from 'node:assert/strict';
import test from 'node:test';
import { queryWiki, wikiQueryInput } from '../backend/server/wiki-query.ts';
import type { ContentObject, Definition, WorkspaceState } from '../contracts/workspace.ts';

const id = () => crypto.randomUUID();
const world = id();
const query = { query:'', id:null, fields:[], locationId:null, relation:null, source:null, offset:0, detailOffset:null };
const run = (state: WorkspaceState, filter: Partial<Parameters<typeof queryWiki>[2]>, blocked: string[] = []) =>
  queryWiki(state, world, wikiQueryInput.parse({ ...query, ...filter }), target => !blocked.includes(target.id));

function fixture() {
  const state: WorkspaceState = { revision:5, worlds:[], definitions:[], objects:[], resources:[], resourceVersions:[] };
  function field(name: string, type: Definition['type'], ...marks: Definition['marks']) {
    const definition = { id:id(), name, type, marks, scope:world, constraints:{}, version:1, comment:name + '字段说明' };
    state.definitions.push(definition);
    return definition.id;
  }
  const title = field('名称','text','title'), alias = field('曾用名','text');
  const retired = field('退役','boolean'), losses = field('失守次数','number'), notes = field('档案','text');
  const source = field('起点','reference','source'), target = field('终点','reference','target');
  const folder = field('目录','reference','navigation'), body = field('正文','resource','body');
  function add(name: string, fields:ContentObject['fields'] = {}, kind = 'entry', worldId = world) {
    const row = { id:id(), worldId, fields:{ 'sys.version':[3], 'sys.kind':[kind], [title]:[name], ...fields } };
    state.objects.push(row);
    return row.id;
  }
  const hidden = add('北岬00'), guild = add('骑士团'), port = add('海港'), archive = add('史册');
  const members = Array.from({length:8}, (_,i) => add('北岬0' + (i+1), { [retired]:[false], [losses]:[0] }));
  const resourceId = id();
  state.resources.push({id:resourceId, worldId:world, path:'手稿', version:3});
  const hero = add('北岬09', { [retired]:[false], [losses]:[0], [folder]:[{ref:port},{ref:archive}],
    [body]:[{resource:resourceId,version:2}], [notes]:['甲'.repeat(4200)+'末字'], [alias]:['雪鸮','回声'] });
  const link = (a:string,b:string) => add('受训于', { [source]:[{ref:a}], [target]:[{ref:b}] }, 'relation');
  const training = link(hero,guild);
  link(guild,members[0]!);
  link(add('同名者', { [retired]:[false] }),guild);
  link(add('另一个人', { [losses]:[0] }),guild);
  add('北岬01', {}, 'entry',id());
  return {state, hidden, members, hero, guild, training, archive, resourceId, retired, alias, notes, source, add};
}

test('filter access before paging, keep distinct identities with the same name and deduplicate locations', () => {
  const {state, hidden, members, hero, add} = fixture();
  const pages = [0,4,8].map(offset => run(state,{ query:'北岬',offset },[hidden]));
  assert.deepEqual(pages.map(p => p.next), [4,8,null]);
  assert.deepEqual(pages.flatMap(p => p.rows.map(r => r.id)), [...members,hero]);
  assert.ok(!JSON.stringify(pages).includes(hidden));
  const second = add('北岬09');
  assert.deepEqual(run(state,{query:'北岬09'}).rows.map(r => r.id).sort(), [hero,second].sort());
});

test('filter on exact false and zero, direction, alias, folder and pinned resource version with independent permissions', () => {
  const {state, hero, guild, training, archive, resourceId, retired, alias, source} = fixture();
  const filter = {fields:[{name:'退役',value:false},{name:'失守次数',value:0}],
    relation:{name:'受训于',otherId:guild,direction:'out' as const}};
  assert.deepEqual(run(state,filter).rows.map(r => r.id), [hero]);
  const combined = {...filter, query:'雪鸮',locationId:archive,source:{resourceId,version:2}};
  const result = run(state,combined);
  assert.deepEqual(result.rows.map(r => r.id),[hero]);
  for (const key of [guild,training,archive,resourceId,retired,alias,source,hero]) {
    assert.ok(result.reads.some(r => r.id === key));
    assert.equal(run(state,combined,[key]).rows.length,0);
  }
  assert.equal(run(state,{ ...combined,source:{resourceId,version:3} }).rows.length,0);
  assert.equal(run(state,{ ...combined,fields:[{name:'退役',value:'false'}] }).rows.length,0);
});

test('read every detail page, recheck secondary references and withhold protected endpoints and definitions', () => {
  const {state, hero, guild, notes, resourceId, training} = fixture();
  const first = run(state,{id:hero,detailOffset:0});
  assert.ok(first.next && !first.partial && first.details);
  const rest = run(state,{id:hero,detailOffset:first.next});
  assert.equal(rest.next,null);
  const text = first.details.text + rest.details!.text;
  assert.doesNotThrow(() => JSON.parse(text));
  assert.match(text,/末字/);
  assert.match(text,/档案字段说明/);
  assert.ok(text.includes(training) && text.includes(guild));
  const safe = JSON.stringify(run(state,{id:hero,detailOffset:0},[guild,notes,resourceId]));
  for (const key of [guild,notes,resourceId,training,'档案字段说明','末字']) assert.ok(!safe.includes(key));
  assert.equal(run(state,{id:training},[guild]).rows.length,0);
});

test('never return a partial relation or expose it through another relation', () => {
  const {state, training, guild, hero, source, add} = fixture();
  const extra = id();
  state.definitions.push({...state.definitions.find(d => d.id === source)!, id:extra});
  state.objects.find(o => o.id === training)!.fields[extra] = [{ref:hero}];
  const target = state.definitions.find(d => d.marks.includes('target'))!.id;
  const outer = add('转述', { [source]:[{ref:training}], [target]:[{ref:hero}] }, 'relation');
  assert.equal(run(state,{id:outer}).rows.length,1);
  for (const key of [extra,guild,training]) assert.equal(run(state,{id:outer},[key]).rows.length,0);
});
