import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { WorkspaceRepository } from '../backend/server/workspace.ts';
import { bodyRefs, command, editWorld, encodeText, newObject, newWorld, relocate, resourceText, saveBody, worldStatus } from '../client/wiki.ts';
import type { ContentObject, Definition, HistoryRecord, Resource, ResourceVersion } from '../contracts/workspace.ts';

test('精简详情不随无关资源增长，编辑器分页保留当前世界的资源',t=>{
  const db=new Database(':memory:');
  t.after(()=>db.close());
  const repo=new WorkspaceRepository(db);
  const world=newWorld(repo.read(),'港口','雾港');
  repo.execute(world.command);
  const worldId=world.worldId;
  const entry=newObject(repo.read(),worldId,'作者','entry');
  repo.execute(entry.command);
  let offset=0;
  for(const total of [0,1000,10000]){
    for(;offset<total;offset+=1000) repo.execute(command(repo.read(),worldId,Array.from({length:1000},(_,i)=>({
      type:'resource.put' as const,id:crypto.randomUUID(),path:'资料/'+(offset+i)+'.txt',worldId,mime:'text/plain',content:'YQ==',space:true,
    }))));
    const samples=Array.from({length:21},()=>{
      const start=performance.now();
      const payload=JSON.stringify(repo.queries.entry(worldId,entry.id,true));
      return {bytes:Buffer.byteLength(payload),ms:performance.now()-start};
    }).sort((a,b)=>a.ms-b.ms);
    t.diagnostic(JSON.stringify({total,...samples[10]}));
    const detail=repo.queries.entry(worldId,entry.id,true);
    assert.equal(detail.resources.length,1);
    assert.equal(detail.versions.length,1);
    assert.ok(samples[10]!.bytes<5000);
    const all=repo.queries.entry(worldId,entry.id);
    assert.equal(all.resources.length,total+2);
    const last=repo.queries.picker(worldId,total);
    assert.equal(last.files.length,2);
    assert.equal(repo.queries.picker(crypto.randomUUID(),0).files.length,0);
  }
});

test('deleting and restoring a world preserves IDs, content, references and refuses new writes while deleted', () => {
  const db = new Database(':memory:');
  try {
    const repo = new WorkspaceRepository(db);
    const { worldId, command: create } = newWorld(repo.read(), '待恢复世界', '原世界蓝图', undefined, 'created');
    repo.execute(create);
    const { id, command: add } = newObject(repo.read(), worldId, '已存条目', 'entry');
    repo.execute(add);
    const deletion = command(repo.read(), worldId, [{ type: 'world.set-deleted', id: worldId, deleted: true }]);
    assert.throws(() => repo.prepare(deletion, { actor: 'agent', taskId: crypto.randomUUID() }), /必须由用户/);
    const references = repo.references();
    const receipt = repo.execute(deletion);
    assert.deepEqual(repo.execute(deletion), receipt);
    assert.deepEqual(repo.references(), references);
    assert.deepEqual(repo.queries.worlds().worlds, []);
    assert.equal(repo.queries.worlds().deletedWorlds?.[0]?.id, worldId);
    assert.equal(repo.queries.entry(worldId, id).object.id, id);
    assert.throws(() => repo.queries.assertEditableWorld(worldId), /此世界已删除/);
    assert.throws(() => repo.execute({ operationId: crypto.randomUUID(), baseRevision: receipt.revision, changes: [{ type: 'object.delete', id }] }), /此世界已删除/);
    repo.execute(command(repo.read(), worldId, [{ type: 'world.set-deleted', id: worldId, deleted: false }]));
    assert.equal(repo.queries.worlds().worlds[0]?.id, worldId);
    assert.equal(repo.queries.worlds().deletedWorlds, undefined);
    assert.deepEqual(repo.references(), references);
  } finally { db.close(); }
});

test('directory and entry reads skip raw versions and history, while ordinary saves validate the affected entry', () => {
  const queries: string[] = [];
  const db = new Database(':memory:', { verbose: sql => { queries.push(String(sql)); } });
  try {
    const repo = new WorkspaceRepository(db);
    const a = newWorld(repo.read(), '甲世界', '', undefined, 'created');
    repo.execute(a.command);
    const b = newWorld(repo.read(), '乙世界', '', undefined, 'created');
    repo.execute(b.command);
    const author = newObject(repo.read(), a.worldId, '艾琳', 'entry');
    const group = newObject(repo.read(), a.worldId, '法师协会', 'entry', [], [], true);
    repo.execute(author.command);
    repo.execute({ ...group.command, baseRevision: repo.read().revision });
    const otherFile = crypto.randomUUID();
    repo.execute(command(repo.read(), b.worldId, [{
      type: 'resource.put', id: otherFile, worldId: b.worldId, path: '资料/笔记.txt',
      mime: 'text/plain', content: encodeText('另一个世界的秘密'.repeat(10_000)),
    }]));
    const own = repo.read().objects.find(object => object.id === author.id)!;
    repo.execute(saveBody(repo.read(), own, '可搜到的星光正文'));
    repo.execute(relocate(repo.read(), repo.read().objects.find(object => object.id === author.id)!, group.id, undefined, true));

    queries.length = 0;
    assert(repo.queries.worlds().worlds.some(world => world.id === a.worldId));
    assert.deepEqual(repo.queries.directory(a.worldId).entries.find(row => row.id === author.id)?.locations, [group.id]);
    assert(repo.queries.directory(a.worldId).entries.every(row => row.worldId === a.worldId));
    assert(queries.some(sql => sql.includes('core_directory WHERE worldId=')));
    assert(!queries.some(sql => /core_resource_versions|core_history|FROM core_objects/i.test(sql)));

    queries.length = 0;
    const detail = repo.queries.entry(a.worldId, author.id);
    assert(!detail.resources.some(resource => resource.id === otherFile));
    assert(detail.versions.every(version => !('content' in version)));
    assert(!queries.some(sql => /core_resource_versions|core_history/i.test(sql)));
    const versionSql = queries.find(sql => sql.includes('CROSS JOIN core_version_info'))!;
    const versionPlan = db.prepare('EXPLAIN QUERY PLAN ' + versionSql).all() as { detail: string }[];
    assert.equal(versionPlan.filter(step => /SEARCH v .*\(id=\?/.test(step.detail)).length, 2);
    assert(!versionPlan.some(step => /SCAN v\b/.test(step.detail)));
    assert.throws(() => repo.queries.resourceVersion(a.worldId, otherFile, 1), /没有该资源/);
    const first = repo.queries.search(a.worldId, '星光正文').matches;
    assert.deepEqual(first.map(row => row.id), [author.id]);
    assert.equal(first[0]!.source, 'Wiki 正文');
    assert.equal(repo.queries.search(a.worldId, '另一个世界的秘密').matches.length, 0);

    const fieldId = crypto.randomUUID();
    repo.execute(command(repo.read(), a.worldId, [{ type: 'definition.put', definition: { id: fieldId, scope: 'global', name: '阵营', type: 'text', marks: ['classification'], constraints: { unique: 'workspace' } } }]));
    const other = newObject(repo.read(), b.worldId, '乙条目', 'entry');
    repo.execute(other.command);
    const update = command(repo.read(), a.worldId, [{ type: 'object.update', id: author.id, set: { [fieldId]: ['观测组'] } }]);
    queries.length = 0;
    const receipt = repo.execute(update);
    assert(!queries.some(sql => /core_resource_versions/.test(sql)));
    assert(!queries.some(sql => /DELETE FROM core_references(?:;|\s*$)/.test(sql)));
    assert.deepEqual(repo.queries.search(a.worldId, '观测组', fieldId).matches.map(row => row.id), [author.id]);
    assert.deepEqual(repo.execute(update), receipt);
    assert.equal(repo.queries.history(a.worldId, author.id).history.filter(record => record.operationId === update.operationId).length, 1);
    assert.throws(() => repo.execute(command(repo.read(), b.worldId, [{ type: 'object.update', id: other.id, set: { [fieldId]: ['观测组'] } }])), /唯一|重复/);
    repo.execute(command(repo.read(), a.worldId, [{ type: 'object.update', id: author.id, set: { [fieldId]: ['巡夜组'] } }]));
    assert.deepEqual(repo.queries.search(a.worldId, '观测组', fieldId).matches, []);
    assert.deepEqual(repo.queries.search(a.worldId, '巡夜组', fieldId).matches.map(row => row.id), [author.id]);
  } finally { db.close(); }
});

test('world renames replace all old title values and the exact resource snapshot survives', () => {
  const db = new Database(':memory:');
  try {
    const repo = new WorkspaceRepository(db);
    const { worldId, command: create } = newWorld(repo.read(), '原名', '世界灵感');
    repo.execute(create);
    const alternate = crypto.randomUUID();
    repo.execute(command(repo.read(), worldId, [
      { type: 'definition.put', definition: { id: alternate, scope: worldId, name: '其他名称', type: 'text', marks: ['title'], constraints: {} } },
      { type: 'object.update', id: worldId, set: { [alternate]: ['另一个旧名', '附加旧名'] } },
    ]));
    const before = repo.read();
    const root = before.objects.find(object => object.id === worldId)!;
    repo.execute(editWorld(before, root, '新名', '', true, false, false));
    const after = repo.read();
    const saved = after.objects.find(object => object.id === worldId)!;
    assert.equal(repo.queries.worlds().worlds[0]?.name, '新名');
    const body = bodyRefs(after, saved)[0]!;
    assert.equal(resourceText(after, body.resource, body.version), '世界灵感');
  } finally { db.close(); }
});

test('confirming and editing an older blueprint preserves other pinned versions', () => {
  const db = new Database(':memory:');
  try {
    const repo = new WorkspaceRepository(db);
    const { worldId, command: create } = newWorld(repo.read(), '版本世界', '原有灵感');
    repo.execute(create);
    const initial = repo.read();
    const root = initial.objects.find(object => object.id === worldId)!;
    const body = bodyRefs(initial, root)[0]!;
    const status = initial.definitions.find(field => field.marks.includes('world-status'))!;
    const { version: _, ...definition } = status;
    const resource = initial.resources.find(file => file.id === body.resource)!;
    repo.execute(command(initial, worldId, [
      { type: 'definition.put', definition: { ...definition, constraints: { options: ['draft'], maxCount: 1 } } },
      { type: 'resource.put', id: resource.id, worldId, path: resource.path, mime: 'text/markdown', content: encodeText('原有灵感') },
      { type: 'object.update', id: worldId, set: { [body.fieldId]: [2, 1].map(version => ({ resource: resource.id, version })) } },
    ]));
    const before = repo.read();
    repo.execute(editWorld(before, before.objects.find(object => object.id === worldId)!, '', '新灵感', false, true, true));
    const after = repo.read();
    const saved = after.objects.find(object => object.id === worldId)!;
    assert.equal(worldStatus(after, saved), 'created');
    assert.deepEqual(bodyRefs(after, saved).map(ref => ref.version), [3, 1]);
    assert.equal(resourceText(after, resource.id, 3), '新灵感');
    assert.equal(resourceText(after, resource.id, 1), '原有灵感');
  } finally { db.close(); }
});

test('search indexes the text bytes of files whose names identify their format', () => {
  const db = new Database(':memory:');
  try {
    const repo = new WorkspaceRepository(db);
    const { worldId, command: create } = newWorld(repo.read(), '文档世界', '');
    repo.execute(create);
    const id = crypto.randomUUID();
    repo.execute(command(repo.read(), worldId, [
      { type: 'resource.put', id, worldId, path: '资料/星图.Markdown', mime: 'application/octet-stream', content: encodeText('罕见验收片段') },
      { type: 'resource.put', id: crypto.randomUUID(), worldId, path: '资料/原件.bin', mime: 'application/octet-stream', content: encodeText('罕见验收片段') },
    ]));
    assert.deepEqual(repo.queries.search(worldId, '罕见验收片段').matches.map(row => [row.id, row.source]), [[id, '空间原文']]);
  } finally { db.close(); }
});

test('a copied v2 database backfills directory edges, historical versions and space membership then reopens', async () => {
  const root = path.resolve(tmpdir());
  const directory = await mkdtemp(path.join(root, 'worldforge-v2-upgrade-'));
  const filename = path.join(directory, 'fixture.sqlite');
  const worldId = crypto.randomUUID(), folder = crypto.randomUUID(), entryId = crypto.randomUUID(), fileId = crypto.randomUUID();
  const titleId = crypto.randomUUID(), navId = crypto.randomUUID(), folderId = crypto.randomUUID(), bodyId = crypto.randomUUID();
  const definition = (id: string, type: Definition['type'], marks: Definition['marks']): Definition => ({ id, type, marks, name: id, scope: worldId, version: 1, constraints: {} });
  const fields = (id: string, kind: string, name: string) => ({
    'sys.id': [id], 'sys.kind': [kind], 'sys.version': [1], 'sys.created': ['2026-12-01'], 'sys.updated': ['2026-12-01'], [titleId]: [name],
  });
  const entry: ContentObject = { id: entryId, worldId, fields: { ...fields(entryId, 'entry', '回填条目'), [navId]: [{ ref: folder }], [bodyId]: [{ resource: fileId, version: 1 }] } };
  const resource: Resource = { id: fileId, worldId, path: 'wiki/original.md', version: 1 };
  const version: ResourceVersion = { id: fileId, version: 1, content: encodeText('旧正文'), mime: 'text/markdown', hash: createHash('sha256').update('旧正文').digest('hex') };
  const definitions = [definition(titleId, 'text', ['title']), definition(navId, 'reference', ['navigation']), definition(folderId, 'boolean', ['navigation-folder']), definition(bodyId, 'resource', ['body'])];
  const old = new Database(filename);
  try {
    old.exec('CREATE TABLE core_worlds(id TEXT PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE core_objects(id TEXT PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE core_definitions(id TEXT PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE core_resources(id TEXT PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE core_resource_versions(id TEXT NOT NULL,version INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(id,version)); CREATE TABLE core_history(revision INTEGER PRIMARY KEY,operationId TEXT UNIQUE NOT NULL,fingerprint TEXT NOT NULL,data TEXT NOT NULL); PRAGMA user_version=2;');
    const insert = (table: string, value: { id: string }) => old.prepare('INSERT INTO ' + table + ' VALUES (?,?)').run(value.id, JSON.stringify(value));
    insert('core_worlds', { id: worldId, rootId: worldId } as { id: string });
    for (const item of definitions) insert('core_definitions', item);
    for (const object of [
      { id: worldId, worldId, fields: fields(worldId, 'world', '旧世界') },
      { id: folder, worldId, fields: { ...fields(folder, 'entry', '旧目录'), [folderId]: [true] } }, entry,
    ]) insert('core_objects', object);
    insert('core_resources', resource);
    old.prepare('INSERT INTO core_resource_versions VALUES (?,?,?)').run(fileId, 1, JSON.stringify(version));
    const history: HistoryRecord = {
      revision: 1, baseRevision: 0, operationId: crypto.randomUUID(), actor: 'user', createdAt: '2026-12-01',
      changes: [
        ...definitions.map(item => ({ collection: 'definitions' as const, id: item.id, before: null, after: item })),
        { collection: 'resources', id: fileId, before: null, after: resource }, { collection: 'objects', id: entryId, before: null, after: entry },
      ],
    };
    old.prepare('INSERT INTO core_history VALUES (?,?,?,?)').run(1, history.operationId, 'fixture', JSON.stringify(history));
  } finally { old.close(); }
  try {
    for (let index = 0; index < 2; index++) {
      const db = new Database(filename);
      try {
        const repo = new WorkspaceRepository(db);
        assert.equal(db.pragma('user_version', { simple: true }), 4);
        assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
        assert.equal(repo.queries.worlds().worlds[0]?.name, '旧世界');
        assert.deepEqual(repo.queries.directory(worldId).entries.find(item => item.id === entryId)?.locations, [folder]);
        assert.deepEqual(repo.queries.files(worldId).files, []);
        assert.deepEqual(repo.queries.resourceVersion(worldId, fileId, 1), version);
        assert.equal(repo.queries.history(worldId, entryId).history.length, 1);
        const detail = db.prepare('EXPLAIN QUERY PLAN SELECT data FROM core_directory WHERE worldId=? ORDER BY title,id').get(worldId) as { detail: string };
        assert.match(detail.detail, /core_directory_world/);
      } finally { db.close(); }
    }
  } finally {
    assert.equal(path.dirname(directory), root);
    await rm(directory, { recursive: true, force: true });
  }
});


import {readWorkspaceRoute} from '../backend/server/workspace-read-http.ts';
import type {WorldSearch} from '../contracts/workspace-read.ts';
test('字段精确查找保留零、假和空格，普通搜索能翻到第61项并检测版本变化',async t=>{
  const db=new Database(':memory:');
  t.after(()=>db.close());
  const repo=new WorkspaceRepository(db);
  const world=newWorld(repo.read(),'南港','');
  repo.execute(world.command);
  const id=world.worldId,entry=newObject(repo.read(),id,'领航员','entry');
  repo.execute(entry.command);
  const age=crypto.randomUUID(),missing=crypto.randomUUID(),home=crypto.randomUUID();
  repo.execute(command(repo.read(),id,[
    {type:'definition.put',definition:{id:age,name:'年龄',type:'number',marks:[],constraints:{}}},
    {type:'definition.put',definition:{id:missing,name:'失踪',type:'boolean',marks:[],constraints:{}}},
    {type:'definition.put',definition:{id:home,name:'籍贯',type:'text',marks:[],constraints:{}}},
    {type:'object.update',id:entry.id,set:{[age]:[0],[missing]:[false],[home]:[' 远湾 ']}},
    ...Array.from({length:61},(_,i)=>({type:'resource.put' as const,worldId:id,id:crypto.randomUUID(),space:true,path:'灯塔'+i+'.txt',mime:'text/plain',content:encodeText('海上晨雾')}))
  ]));
  const search=(q:string)=>readWorkspaceRoute(new URL('http://localhost/api/core/worlds/'+id+'/search?'+q),repo.queries,repo.index) as Promise<WorldSearch>;
  for(const [field,value] of [[age,'0'],[missing,'false'],[home,' 远湾 ']] as const) {
    assert.deepEqual((await search('field='+field+'&q='+encodeURIComponent(value))).matches.map(m=>m.id),[entry.id]);
  }
  assert.equal((await search('field='+home+'&q=远湾')).matches.length,0);
  assert.equal((await search('field='+missing+'&q=true')).matches.length,0);
  const first=await search('q=灯塔');
  assert.equal(first.matches.length,60);
  assert.equal(first.next,60);
  const page='q=灯塔&offset=60&revision='+first.revision;
  const second=await search(page);
  assert.equal(second.next,null);
  assert.equal(new Set([...first.matches,...second.matches].map(m=>m.id)).size,61);
  const hit=(await search('q=晨雾')).matches[0];
  assert.deepEqual([hit?.version,hit?.start,hit?.end],[1,2,4]);
  repo.execute(newObject(repo.read(),id,'船长','entry').command);
  await assert.rejects(search(page),/重新搜索/);
});
