import type Database from 'better-sqlite3';
import { AppError } from '../core/errors.ts';
import { affectedFields, editedFields, editScope } from '../core/object-edit.ts';
import { bodyRefs, isFolder, kindOf, locationsOf, resourceText, textResourceKind, titleOf, worldStatus } from '../../client/wiki.ts';
import type { ContentObject, Definition, Difference, HistoryRecord, Resource, ResourceVersion, WorkspaceCommand, WorkspaceState } from '../../contracts/workspace.ts';
import type { DirectoryEntry, EntryDetail, EntryHistory, FileVersions, HistoricalEntry, SearchMatch, VersionInfo, WorldDirectory, WorldFiles, WorldList, WorldSearch } from '../../contracts/workspace-read.ts';
import { resourceMembership } from './resource-space.ts';
import { isRelationDefinition } from '../../contracts/relations.ts';

export type EditDependencies = Pick<WorkspaceState, 'worlds'|'objects'|'definitions'|'resources'> & {
  editRevision: number;
  resourceVersions: VersionInfo[];
};
type EditRead = EditDependencies | { full: 'command'|'object'|'unique'|'relation' };

function notFound(message: string): never {
  throw new AppError('NOT_FOUND', message, 404);
}

function indexedField(definition: Definition) {
  return definition.type === 'choice' || definition.type === 'text' && definition.marks.some(mark => mark === 'title' || mark === 'classification');
}

export class WorkspaceReads {
  constructor(private db: Database.Database) {}

  revision() {
    return (this.db.prepare('SELECT revision FROM core_meta WHERE id=1').get() as { revision: number }).revision;
  }

  private rows<T>(sql: string, ...args: unknown[]) {
    return (this.db.prepare(sql).all(...args) as { data: string }[]).map(row => JSON.parse(row.data) as T);
  }

  private first<T>(sql: string, ...args: unknown[]): T | undefined {
    const row = this.db.prepare(sql).get(...args) as { data: string } | undefined;
    return row && JSON.parse(row.data) as T;
  }

  migrateDirectory(history: () => HistoryRecord[]) {
    this.db.exec(
      "ALTER TABLE core_objects ADD COLUMN worldId TEXT GENERATED ALWAYS AS (json_extract(data, '$.worldId')) VIRTUAL;" +
      "ALTER TABLE core_definitions ADD COLUMN scope TEXT GENERATED ALWAYS AS (json_extract(data, '$.scope')) VIRTUAL;" +
      "ALTER TABLE core_resources ADD COLUMN worldId TEXT GENERATED ALWAYS AS (json_extract(data, '$.worldId')) VIRTUAL;" +
      'CREATE INDEX core_objects_world ON core_objects(worldId,id);' +
      'CREATE INDEX core_definitions_scope ON core_definitions(scope,id);' +
      'CREATE INDEX core_resources_world ON core_resources(worldId,id);' +
      'CREATE INDEX core_references_target ON core_references(targetId,kind,ownerId);' +
      'CREATE TABLE core_directory (id TEXT PRIMARY KEY, worldId TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL);' +
      'CREATE INDEX core_directory_world ON core_directory(worldId,title,id);' +
      'CREATE TABLE core_field_search (worldId TEXT NOT NULL, fieldId TEXT NOT NULL, value TEXT NOT NULL, objectId TEXT NOT NULL, PRIMARY KEY(worldId,fieldId,value,objectId));' +
      'CREATE INDEX core_field_search_object ON core_field_search(objectId);' +
      'CREATE TABLE core_version_info (id TEXT NOT NULL,version INTEGER NOT NULL,mime TEXT NOT NULL,hash TEXT NOT NULL, PRIMARY KEY(id,version));' +
      'CREATE TABLE core_resource_owners (id TEXT PRIMARY KEY,worldId TEXT NOT NULL);' +
      'CREATE TABLE core_history_objects (id TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(id,revision));' +
      "INSERT INTO core_version_info SELECT id,version,json_extract(data,'$.mime'),json_extract(data,'$.hash') FROM core_resource_versions;"
    );
    const records = history();
    for (const record of records) this.recordHistory(record);
    const resources = this.rows<Resource>('SELECT data FROM core_resources ORDER BY id');
    const saveResource = this.db.prepare('UPDATE core_resources SET data=? WHERE id=?');
    const owner = this.db.prepare('INSERT OR IGNORE INTO core_resource_owners VALUES (?,?)');
    if (resources.some(resource => resource.space === undefined)) {
      const normalized = resourceMembership({ revision: 0, resources, worlds: [], definitions: [], objects: [], resourceVersions: [] }, records);
      for (const resource of normalized.resources) saveResource.run(JSON.stringify(resource), resource.id);
    }
    for (const resource of resources) owner.run(resource.id, resource.worldId);
    this.syncDirectory(this.rows<ContentObject>('SELECT data FROM core_objects ORDER BY id'), this.allDefinitions());
  }

  private allDefinitions() {
    return this.rows<Definition>('SELECT data FROM core_definitions ORDER BY id');
  }

  /** Only for ordinary edits within one world. Never a workspace snapshot. */
  editDependencies(command: WorkspaceCommand): EditRead {
    const edits = command.changes;
    if (!edits.length || !edits.every(change => change.type === 'object.update')) return {full:'command'};
    const byId = new Map(edits.map(edit => [edit.id, edit]));
    if (byId.size !== edits.length) return {full:'command'};
    return this.db.transaction((): EditRead => {
      // Keep the same validation and history order as a full read.
      const keys = JSON.stringify([...byId.keys()]);
      const objects = edits.length === 1
        ? this.rows<ContentObject>('SELECT data FROM core_objects WHERE id=?', edits[0]!.id)
        : this.rows<ContentObject>('SELECT data FROM core_objects WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id', keys);
      const world = objects[0]?.worldId;
      if (!world || objects.length !== edits.length || objects.some(o =>
        o.worldId !== world || kindOf(o) !== 'entry' || !byId.has(o.id))) return {full:'object'};
      const ids = new Set<string>();
      const candidates = objects.map(original => {
        const edit = byId.get(original.id)!;
        for (const id of affectedFields(original, edit)) ids.add(id);
        return { original, fields: editedFields(original, edit) };
      });
      const definitions = this.rows<Definition>(
        'SELECT data FROM core_definitions WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id',
        JSON.stringify([...ids]));
      const scope = editScope(definitions, candidates);
      if ('full' in scope) return scope;
      const targets = new Set<string>();
      const files = new Set<string>();
      const versions: [string, number][] = [];
      const types = new Map(definitions.map(d => [d.id,d.type]));
      for (const {fields} of candidates) for (const [id,values] of Object.entries(fields)) {
        const type = types.get(id);
        if (type !== 'reference' && type !== 'resource') continue;
        for (const value of values) {
          // Malformed values go through the same field validator as full reads.
          const ref = value as { ref?: unknown; resource?: unknown; version?: unknown } | null;
          if (type === 'reference' && typeof ref?.ref === 'string' && !byId.has(ref.ref)) targets.add(ref.ref);
          if (type === 'resource' && typeof ref?.resource === 'string' && typeof ref.version === 'number') {
            files.add(ref.resource);
            versions.push([ref.resource, ref.version]);
          }
        }
      }
      if (scope.worldKeys.length) {
        // Keep historical duplicates visible to uniqueLookup. Search indexes
        // omit some value types and cannot establish uniqueness.
        const peers = this.rows<ContentObject>(`SELECT data FROM core_objects WHERE worldId=? AND id NOT IN (SELECT value FROM json_each(?))
          AND EXISTS (SELECT 1 FROM json_each(data,'$.fields') WHERE key IN (SELECT value FROM json_each(?)))`,
          world, keys, JSON.stringify(scope.worldKeys));
        for (const peer of peers) { objects.push(peer); targets.delete(peer.id); }
      }
      if (targets.size) objects.push(...this.rows<ContentObject>(
        'SELECT data FROM core_objects WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify([...targets])));
      const resources = files.size ? this.rows<Resource>(
        'SELECT data FROM core_resources WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify([...files])) : [];
      const resourceVersions = versions.length ? this.db.prepare(`
        SELECT DISTINCT v.id,v.version,v.mime,v.hash FROM json_each(?) AS link
        CROSS JOIN core_version_info v ON v.id=json_extract(link.value,'$[0]') AND v.version=json_extract(link.value,'$[1]')
      `).all(JSON.stringify(versions)) as VersionInfo[] : [];
      const worlds = this.rows<WorkspaceState['worlds'][number]>(
        'SELECT data FROM core_worlds WHERE id IN (?,?)', world, command.worldId ?? world);
      return { editRevision: this.revision(), worlds, definitions, objects, resources, resourceVersions };
    })();
  }

  syncDirectory(objects: ContentObject[], definitions: Definition[], changes?: Difference[]) {
    const updates = new Set(changes?.filter(change => change.collection === 'objects').map(change => change.id));
    if (!changes || changes.some(change => change.collection === 'definitions')) {
      this.db.exec('DELETE FROM core_directory; DELETE FROM core_field_search;');
    } else {
      for (const id of updates) {
        this.db.prepare('DELETE FROM core_directory WHERE id=?').run(id);
        this.db.prepare('DELETE FROM core_field_search WHERE objectId=?').run(id);
      }
      objects = objects.filter(object => updates.has(object.id));
    }
    const ordered = [...definitions].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const state: WorkspaceState = { revision: 0, definitions: ordered, worlds: [], objects: [], resources: [], resourceVersions: [] };
    const insert = this.db.prepare('INSERT INTO core_directory VALUES (?,?,?,?,?,?)');
    const term = this.db.prepare('INSERT OR IGNORE INTO core_field_search VALUES (?,?,?,?)');
    for (const object of objects) {
      const entry: DirectoryEntry = {
        id: object.id, worldId: object.worldId, title: titleOf(state, object), kind: kindOf(object),
        folder: isFolder(state, object), relationDefinition: isRelationDefinition(state, object), locations: [...new Set(locationsOf(state, object))],
      };
      insert.run(entry.id, entry.worldId, entry.title, entry.kind, worldStatus(state, object) === 'draft' ? 'draft' : 'created', JSON.stringify(entry));
      if (entry.kind !== 'world') for (const definition of definitions) {
        if (!indexedField(definition)) continue;
        for (const value of object.fields[definition.id] ?? []) {
          if (typeof value === 'string' && value.length <= 250) term.run(entry.worldId, definition.id, value, entry.id);
        }
      }
    }
  }

  recordHistory(record: HistoryRecord) {
    const insert = this.db.prepare('INSERT OR IGNORE INTO core_history_objects VALUES (?,?)');
    const owner = this.db.prepare('INSERT OR IGNORE INTO core_resource_owners VALUES (?,?)');
    for (const change of record.changes) {
      if (change.collection === 'objects') insert.run(change.id, record.revision);
      if (change.collection === 'resources') {
        const resource = (change.after ?? change.before) as Resource | null;
        if (resource) owner.run(resource.id, resource.worldId);
      }
    }
  }

  versionCatalog(): VersionInfo[] {
    return this.db.prepare('SELECT id,version,mime,hash FROM core_version_info ORDER BY id,version').all() as VersionInfo[];
  }

  saveVersion(version: ResourceVersion) {
    this.db.prepare('INSERT INTO core_resource_versions VALUES (?,?,?)').run(version.id, version.version, JSON.stringify(version));
    this.db.prepare('INSERT INTO core_version_info VALUES (?,?,?,?)').run(version.id, version.version, version.mime, version.hash);
  }

  private world(worldId: string) {
    if (!this.db.prepare('SELECT 1 FROM core_worlds WHERE id=?').get(worldId)) notFound('没有找到此世界。');
  }

  assertEditableWorld(worldId: string) {
    const world = this.db.prepare("SELECT json_extract(data, '$.deleted') AS deleted FROM core_worlds WHERE id=?").get(worldId) as { deleted: number | null } | undefined;
    if (!world) notFound('没有找到此世界。');
    if (world?.deleted) throw new AppError('WORLD_DELETED', '此世界已删除。请先恢复再编辑。', 409);
  }

  worlds(): WorldList {
    return this.db.transaction(() => {
      const rows = this.db.prepare("SELECT w.id, d.title AS name, d.status, json_extract(w.data, '$.deleted') AS deleted FROM core_worlds w JOIN core_directory d ON d.id=w.id ORDER BY d.title,w.id")
        .all() as (WorldList['worlds'][number] & { deleted: number | null })[];
      const worlds: WorldList['worlds'] = [], deletedWorlds: WorldList['worlds'] = [];
      for (const { deleted, ...world } of rows) (deleted ? deletedWorlds : worlds).push(world);
      return { revision: this.revision(), worlds, ...(deletedWorlds.length ? { deletedWorlds } : {}) };
    })();
  }

  directory(worldId: string): WorldDirectory {
    return this.db.transaction(() => {
      this.world(worldId);
      return { revision: this.revision(), entries: this.rows<DirectoryEntry>('SELECT data FROM core_directory WHERE worldId=? ORDER BY title,id', worldId) };
    })();
  }

  picker(worldId:string,offset:number):WorldFiles {
    return this.db.transaction(()=>({
      revision:this.revision(),
      files:this.rows<Resource>('SELECT data FROM core_resources WHERE worldId=? ORDER BY id LIMIT 50 OFFSET ?',worldId,offset),
    }))();
  }

  files(worldId: string): WorldFiles {
    return this.db.transaction(() => {
      this.world(worldId);
      const files = this.rows<Resource>("SELECT data FROM core_resources WHERE worldId=? AND COALESCE(json_extract(data,'$.space'),1) != 0 ORDER BY id", worldId);
      const versions = this.db.prepare("SELECT r.id,v.hash,b.size FROM core_resources r JOIN core_version_info v ON r.id=v.id AND v.version=json_extract(r.data,'$.version') LEFT JOIN space_blobs b ON b.world=r.worldId AND b.hash=v.hash AND b.attached=1 WHERE r.worldId=?").all(worldId) as {id:string;hash:string;size:number|null}[];
      const info = new Map(versions.map(v => [v.id,v]));
      return { revision: this.revision(), files:files.map(f => ({...f,hash:info.get(f.id)?.hash,bytes:info.get(f.id)?.size ?? undefined})) };
    })();
  }

  ownedObject(worldId:string,id:string) {
    return this.first<ContentObject>('SELECT data FROM core_objects WHERE worldId=? AND id=?', worldId, id);
  }

  entry(worldId: string, id: string, linkedOnly=false): EntryDetail {
    return this.db.transaction(() => {
      const object = this.ownedObject(worldId,id);
      if (!object) notFound('此世界中没有该条目。');
      const definitions = this.rows<Definition>("SELECT data FROM core_definitions WHERE scope IN ('global',?) ORDER BY id", worldId);
      const referenced = "SELECT r.data FROM core_references x JOIN core_resources r ON x.targetId=r.id WHERE x.ownerId=? AND x.kind='resource'";
      const resources = linkedOnly ? this.rows<Resource>('SELECT DISTINCT data FROM ('+referenced+')',id)
        : this.rows<Resource>('SELECT data FROM core_resources WHERE worldId=? UNION '+referenced,worldId,id);
      const linked = this.rows<DirectoryEntry>("SELECT d.data FROM core_directory d WHERE d.id IN (SELECT targetId FROM core_references WHERE ownerId=? AND kind='object' UNION SELECT ownerId FROM core_references WHERE targetId=? AND kind='object')", id, id);
      const versions = linkedOnly ? this.db.prepare(`
        SELECT DISTINCT v.id,v.version,v.mime,v.hash FROM core_references x
        CROSS JOIN core_version_info v ON v.id=x.targetId
        WHERE x.ownerId=? AND x.kind='resource' ORDER BY 1,2
      `).all(id) as VersionInfo[] : this.db.prepare(`
        SELECT v.id,v.version,v.mime,v.hash FROM core_resources r
        CROSS JOIN core_version_info v ON v.id=r.id AND v.version=json_extract(r.data,'$.version')
        WHERE r.worldId=?
        UNION
        SELECT v.id,v.version,v.mime,v.hash FROM core_references x
        CROSS JOIN core_version_info v ON v.id=x.targetId
        WHERE x.ownerId=? AND x.kind='resource'
        ORDER BY 1,2
      `).all(worldId, id) as VersionInfo[];
      return { revision: this.revision(), object, definitions, resources, linked, versions };
    })();
  }

  history(worldId: string, id: string): EntryHistory {
    return this.db.transaction(() => {
      if (!this.db.prepare('SELECT 1 FROM core_objects WHERE worldId=? AND id=?').get(worldId, id)) notFound('此世界中没有该条目。');
      const history = this.rows<HistoryRecord>('SELECT h.data FROM core_history_objects i JOIN core_history h ON h.revision=i.revision WHERE i.id=? ORDER BY i.revision DESC', id)
        .map(record => ({ ...record, changes: record.changes.filter(change => change.collection === 'objects' && change.id === id) }));
      const fieldIds = new Set<string>();
      for (const record of history) for (const change of record.changes) {
        for (const object of [change.before, change.after] as (ContentObject | null)[]) {
          for (const fieldId of Object.keys(object?.fields ?? {})) if (!fieldId.startsWith('sys.')) fieldIds.add(fieldId);
        }
      }
      const ids = JSON.stringify([...fieldIds]);
      const definitions = new Map(this.rows<Definition>('SELECT data FROM core_definitions WHERE id IN (SELECT value FROM json_each(?))', ids).map(field => [field.id, field]));
      // A live definition at version 1 cannot have changed or reused a deleted identity.
      const changedFields = [...fieldIds].filter(fieldId => definitions.get(fieldId)?.version !== 1);
      // Roll back definition changes to the two sides of each object revision.
      const edits = changedFields.length ? this.db.prepare(`
        SELECT h.revision, json_extract(c.value,'$.id') AS id, json_extract(c.value,'$.before') AS before
        FROM core_history h, json_each(h.data,'$.changes') c
        WHERE h.revision>=? AND json_extract(c.value,'$.collection')='definitions'
          AND json_extract(c.value,'$.id') IN (SELECT value FROM json_each(?))
        ORDER BY h.revision DESC
      `).all(history.at(-1)!.revision, JSON.stringify(changedFields)) as { revision: number; id: string; before: string | null }[] : [];
      let cursor = 0;
      const rewind = (revision: number) => {
        while (cursor < edits.length && edits[cursor]!.revision > revision) {
          const edit = edits[cursor++]!;
          if (edit.before) definitions.set(edit.id, JSON.parse(edit.before) as Definition);
          else definitions.delete(edit.id);
        }
      };
      const owner = this.db.prepare('SELECT worldId FROM core_resource_owners WHERE id=?');
      const snapshot = (object: ContentObject | null): HistoricalEntry | null => {
        if (!object) return null;
        const state: WorkspaceState = { revision: 0, definitions: [...definitions.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0), worlds: [], objects: [], resources: [], resourceVersions: [] };
        const bodies = bodyRefs(state, object).flatMap(ref => {
          const resource = owner.get(ref.resource) as { worldId: string } | undefined;
          return resource ? [{ label: ref.fieldName, worldId: resource.worldId, resourceId: ref.resource, version: ref.version }] : [];
        });
        return { title: titleOf(state, object), bodies };
      };
      return { history: history.map(record => {
        const change = record.changes[0]!;
        rewind(record.revision);
        const after = snapshot(change.after as ContentObject | null);
        rewind(record.revision - 1);
        const before = snapshot(change.before as ContentObject | null);
        return { ...record, snapshots: { before, after } };
      }) };
    })();
  }

  private resource(worldId: string, id: string) {
    if (!this.db.prepare('SELECT 1 FROM core_resource_owners WHERE worldId=? AND id=?').get(worldId, id)) notFound('此世界中没有该资源。');
  }

  versions(worldId: string, id: string): FileVersions {
    this.resource(worldId, id);
    return { versions: this.db.prepare('SELECT id,version,mime,hash FROM core_version_info WHERE id=? ORDER BY version DESC').all(id) as VersionInfo[] };
  }

  checkResourceVersion(worldId: string, id: string, version: number) {
    this.resource(worldId, id);
    if (!this.db.prepare('SELECT 1 FROM core_version_info WHERE id=? AND version=?').get(id, version)) notFound('该资源版本不存在。');
  }

  resourcePath(worldId: string, id: string) {
    return this.ownedResource(worldId, id)?.path;
  }

  versionPath(worldId:string,id:string,version:number):string|undefined {
    const current=this.ownedResource(worldId,id);
    if(current?.version===version) return current.path;
    this.checkResourceVersion(worldId,id,version);
    // Path and extension belong to the selected version, even after deletion.
    return this.db.prepare(`SELECT json_extract(c.value,'$.after.path') FROM core_history h,
      json_each(h.data,'$.changes') c WHERE json_extract(c.value,'$.collection')='resources'
      AND json_extract(c.value,'$.id')=? AND json_extract(c.value,'$.after.worldId')=?
      AND json_extract(c.value,'$.after.version')=? ORDER BY h.revision DESC LIMIT 1`)
      .pluck().get(id,worldId,version) as string|undefined;
  }

  ownedResources(worldId: string) {
    return this.rows<Resource>('SELECT data FROM core_resources WHERE worldId=? ORDER BY id', worldId);
  }

  ownedResource(worldId: string, id: string) {
    return this.first<Resource>('SELECT data FROM core_resources WHERE id=? AND worldId=?', id, worldId);
  }

  resourceBodyOwner(worldId: string, id: string) {
    return (this.db.prepare(`SELECT x.ownerId FROM core_references x JOIN core_objects o ON o.id=x.ownerId
      JOIN core_definitions d ON d.id=x.fieldId, json_each(d.data,'$.marks') m
      WHERE x.targetId=? AND x.kind='resource' AND o.worldId=? AND m.value='body' ORDER BY x.ownerId LIMIT 1`).get(id, worldId) as { ownerId: string } | undefined)?.ownerId;
  }

  resourceOwnerObjects(worldId:string,id:string) {
    return this.rows<ContentObject>(`SELECT o.data FROM core_objects o WHERE o.worldId=? AND o.id IN
      (SELECT x.ownerId FROM core_references x WHERE x.targetId=? AND x.kind='resource') ORDER BY o.id`,worldId,id);
  }

  resourceReferenceOwners(worldId: string, id: string) {
    const rows = this.db.prepare(`SELECT DISTINCT x.ownerId FROM core_references x JOIN core_objects o ON o.id=x.ownerId
      WHERE x.targetId=? AND x.kind='resource' AND o.worldId=? ORDER BY x.ownerId`).all(id, worldId) as { ownerId: string }[];
    return rows.map(row => row.ownerId);
  }

  resourceVersion(worldId: string, id: string, version: number) {
    this.resource(worldId, id);
    return this.first<ResourceVersion>('SELECT data FROM core_resource_versions WHERE id=? AND version=?', id, version) ?? notFound('该资源版本不存在。');
  }

  search(worldId: string, query: string, fieldId?: string, limit=60): WorldSearch {
    return this.db.transaction(() => {
      this.world(worldId);
      const matches = new Map<string, SearchMatch>();
      const needle = query.toLowerCase();
      const record = (kind: SearchMatch['kind'], id: string, title: string, source: string, value: string, version?:number) => {
        const position = value.toLowerCase().indexOf(needle);
        const key = kind + ':' + id;
        if (position !== -1 && !matches.has(key) && matches.size < limit) {
          matches.set(key, { kind, id, title, source, ...(version?{version,start:position,end:position+query.length}:{}), excerpt: value.slice(Math.max(0, position - 36), position + query.length + 64) });
        }
      };
      if (fieldId) {
        const field = this.first<Definition>("SELECT data FROM core_definitions WHERE id=? AND scope IN ('global',?)", fieldId, worldId);
        if (!field) return {matches:[]};
        const numeric=field.type==='number', flag=field.type==='boolean';
        if(!numeric&&!flag&&!['text','choice'].includes(field.type))
          throw new AppError('MODEL_INVALID','暂不支持按此字段类型精确搜索。',422);
        if(numeric && (!query.trim() || !Number.isFinite(Number(query))) ||
          flag && !['true','false','是','否'].includes(query.trim().toLowerCase()))
          throw new AppError('MODEL_INVALID',numeric?'请输入有效数字。':'请输入 true、false、是或否。',422);
        const key=numeric?Number(query):flag?Number(['true','是'].includes(query.trim().toLowerCase())):query;
        const types=numeric?"('integer','real')":flag?"('true','false')":"('text')";
        const rows = (!numeric && !flag && indexedField(field)
          ? this.db.prepare('SELECT DISTINCT d.id,d.title FROM core_field_search t JOIN core_directory d ON d.id=t.objectId WHERE t.worldId=? AND t.fieldId=? AND t.value=? ORDER BY d.title,d.id LIMIT ?').all(worldId,fieldId,key,limit)
          : this.db.prepare("SELECT DISTINCT d.id,d.title FROM core_objects o JOIN core_directory d ON d.id=o.id, json_each(o.data,?) v WHERE o.worldId=? AND d.kind!='world' AND v.type IN "+types+" AND v.value=? ORDER BY d.title,d.id LIMIT ?").all('$.fields."'+fieldId+'"',worldId,key,limit)
        ) as {id:string;title:string}[];
        return {matches:rows.map(row=>({...row,kind:'entry' as const,source:'Wiki 字段',excerpt:flag?String(Boolean(key)):String(key)}))};
      }
      const entries = this.directory(worldId).entries.filter(entry => entry.kind !== 'world');
      for (const entry of entries) record('entry', entry.id, entry.title, 'Wiki 标题', entry.title);
      const values = this.db.prepare('SELECT d.id,d.title,t.value FROM core_field_search t JOIN core_directory d ON d.id=t.objectId WHERE t.worldId=? ORDER BY d.id,t.fieldId,t.value').iterate(worldId) as Iterable<{ id: string; title: string; value: string }>;
      for (const row of values) record('entry', row.id, row.title, 'Wiki 字段', row.value);
      const definitions = this.rows<Definition>("SELECT data FROM core_definitions WHERE scope IN ('global',?) ORDER BY id", worldId);
      const scoped = this.rows<ContentObject>("SELECT data FROM core_objects WHERE worldId=? AND json_extract(data,'$.fields.\"sys.kind\"[0]') != 'world'", worldId);
      const resources = this.rows<Resource>('SELECT data FROM core_resources WHERE worldId=? ORDER BY id', worldId);
      const state: WorkspaceState = { revision: 0, worlds: [], definitions, objects: scoped, resources, resourceVersions: [] };
      const currentResources = new Map(resources.map(resource => [resource.id, resource]));
      const versionType = this.db.prepare('SELECT mime FROM core_version_info WHERE id=? AND version=?');
      const text = (id: string, version: number, path = '') => {
        const metadata = versionType.get(id, version) as Pick<VersionInfo, 'mime'> | undefined;
        if (!metadata || !textResourceKind(path, metadata.mime)) return '';
        const saved = this.first<ResourceVersion>('SELECT data FROM core_resource_versions WHERE id=? AND version=?', id, version);
        if (!saved) return '';
        try { return resourceText({ ...state, resourceVersions: [saved] }, id, version); } catch { return ''; }
      };
      for (const object of scoped) {
        if (matches.size >= limit) break;
        if (matches.has('entry:' + object.id)) continue;
        for (const [field, values] of Object.entries(object.fields)) {
          if (!field.startsWith('sys.')) for (const value of values) if (typeof value === 'string') record('entry', object.id, titleOf(state, object), 'Wiki 字段', value);
        }
        for (const ref of bodyRefs(state, object)) {
          if (!matches.has('entry:' + object.id)) {
            const resource = currentResources.get(ref.resource) ?? this.first<Resource>('SELECT data FROM core_resources WHERE id=?', ref.resource);
            record('entry', object.id, titleOf(state, object), 'Wiki 正文', text(ref.resource, ref.version, resource?.path));
          }
        }
      }
      for (const resource of resources) {
        if (matches.size >= limit) break;
        if (!resource.space) continue;
        record('file', resource.id, resource.path, '空间资料', resource.path);
        if (!matches.has('file:' + resource.id)) record('file', resource.id, resource.path, '空间原文', text(resource.id, resource.version, resource.path),resource.version);
      }
      return { matches: [...matches.values()] };
    })();
  }
}
