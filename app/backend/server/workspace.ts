import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { AppError } from '../core/errors.ts';
import { affectedFields, affectsRelations, changesHierarchy, editedFields } from '../core/object-edit.ts';
import { synchronizeRelations } from '../core/relations.ts';
import { resourceMembership } from './resource-space.ts';
import { SpaceIndex } from './space-index.ts';
import { installSpace, SpaceBlobs } from './space-blobs.ts';
import { WorkspaceReads } from './workspace-reads.ts';
import { migrateTaskStorage } from './task-storage-migration.ts';
import { migrateWorkspace, requireChunkReader, supportedVersion } from './storage-version.ts';
import { canonical, commandSchema, kindOf, objectVersion, roles, systemDefinitions, validateObjects, validateState, type ContentObject, type Definition, type Difference, type Origin, type HistoryRecord, type Receipt, type ReferenceIndex, type Resource, type ResourceVersion, type WorkspaceCommand, type WorkspaceState } from '../core/model.ts';

export type CommitStage = 'afterRows' | 'beforeHistory' | 'afterCommit';
export interface PreparedCommand { recovery?: HistoryRecord['recovery']; command: WorkspaceCommand; fingerprint: string; state: WorkspaceState; changes: Difference[]; references: ReferenceIndex[]; referenceOwners?: string[]; versions: ResourceVersion[]; identity?: { actor: 'agent'; taskId: string } & Origin }
type PreparedEdit = Omit<PreparedCommand, 'state'|'referenceOwners'> & {
  directory: Pick<WorkspaceState, 'objects'|'definitions'>;
  referenceOwners: string[];
};
type PrepareOptions = Pick<PreparedCommand,'identity'|'recovery'> & { reuse?: string };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function invalid(message: string): never { throw new AppError('MODEL_INVALID', message, 422); }

function isOrdinaryUpdate(command: WorkspaceCommand, before: WorkspaceState) {
  if (!command.changes.every(change => change.type === 'object.update')) return false;
  const special = new Set(before.definitions.filter(affectsRelations).map(d => d.id));
  const hierarchy = before.definitions.filter(d => d.marks.includes('navigation') || d.marks.includes('navigation-folder'));
  return command.changes.every(change => {
    const original = before.objects.find(object => object.id === change.id);
    if (!original || kindOf(original) === 'relation') return false;
    const next = editedFields(original,change);
    return Boolean(!hierarchy.some(d => changesHierarchy(d, original, next)) &&
      ![...affectedFields(original, change)].some(id => special.has(id)));
  });
}

/** One command boundary for manual writes; future Agent tools must add authorization before calling it. */
export class WorkspaceRepository {
  private prepared = new WeakSet<PreparedCommand | PreparedEdit>();
  readonly queries: WorkspaceReads;
  readonly blobs: SpaceBlobs;
  readonly index: SpaceIndex;
  constructor(private db: Database.Database, private notify: () => void = () => {}, private fault?: (stage: CommitStage) => void) {
    this.queries = new WorkspaceReads(db);
    this.blobs = new SpaceBlobs(db,worldId=>this.queries.assertEditableWorld(worldId));
    this.index = new SpaceIndex(db, this);
    db.transaction(() => {
      supportedVersion(db);
      db.exec(`
        CREATE TABLE IF NOT EXISTS core_meta (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS core_worlds (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS core_definitions (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS core_objects (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS core_resources (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS core_resource_versions (id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(id,version));
        CREATE TABLE IF NOT EXISTS core_history (revision INTEGER PRIMARY KEY, operationId TEXT UNIQUE NOT NULL, fingerprint TEXT NOT NULL, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS core_references (ownerId TEXT NOT NULL, fieldId TEXT NOT NULL, targetId TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(ownerId,fieldId,targetId,kind));
        CREATE TABLE IF NOT EXISTS core_identities (id TEXT PRIMARY KEY, collection TEXT NOT NULL);
      `);
      if (!db.prepare('SELECT 1 FROM core_meta WHERE id=1').get()) {
        db.prepare('INSERT INTO core_meta VALUES (1,0)').run();
        for (const definition of systemDefinitions()) db.prepare('INSERT INTO core_definitions VALUES (?,?)').run(definition.id, JSON.stringify(definition));
      }
      for (const table of ['definitions', 'objects', 'resources']) db.prepare(`INSERT OR IGNORE INTO core_identities SELECT id, '${table}' FROM core_${table}`).run();
      migrateWorkspace(db, () => this.queries.migrateDirectory(() => this.history()), () => migrateTaskStorage(db));
      installSpace(db);
    })();
  }

  read(withContent = true): WorkspaceState {
    return this.db.transaction(() => {
      const rows = <T>(table: string) => (this.db.prepare(`SELECT data FROM ${table} ORDER BY id`).all() as { data: string }[]).map(row => JSON.parse(row.data) as T);
      const state: WorkspaceState = {
        revision: this.queries.revision(),
        worlds: rows<WorkspaceState['worlds'][number]>('core_worlds'), definitions: rows<Definition>('core_definitions'), objects: rows<ContentObject>('core_objects'),
        resources: rows<WorkspaceState['resources'][number]>('core_resources'),
        resourceVersions: withContent ? rows<ResourceVersion>('core_resource_versions') : this.queries.versionCatalog().map(version => ({ ...version, content: '' })),
      };
      return state.resources.some(resource => resource.space === undefined) ? resourceMembership(state, this.history()) : state;
    })();
  }

  history(): HistoryRecord[] { return (this.db.prepare('SELECT data FROM core_history ORDER BY revision DESC').all() as { data: string }[]).map(row => JSON.parse(row.data)); }
  taskReceipt(taskId:string, operationId?:string): Receipt | undefined {
    if (!operationId) return;
    const row=this.db.prepare(`SELECT revision FROM core_history WHERE operationId=?
      AND json_extract(data,'$.actor')='agent' AND json_extract(data,'$.taskId')=?`).get(operationId,taskId) as {revision:number}|undefined;
    if (row) return {operationId,revision:row.revision};
  }
  references(): ReferenceIndex[] { return this.db.prepare('SELECT * FROM core_references ORDER BY ownerId,fieldId,targetId').all() as ReferenceIndex[]; }
  private prior(command: WorkspaceCommand, fingerprint: string, identity?: { actor: 'agent'; taskId: string }): Receipt | undefined {
    const row = this.db.prepare('SELECT revision, fingerprint, data FROM core_history WHERE operationId=?').get(command.operationId) as { revision: number; fingerprint: string; data: string } | undefined;
    if (!row) return;
    const record = JSON.parse(row.data) as HistoryRecord;
    if (record.actor !== (identity?.actor ?? 'user') || record.taskId !== identity?.taskId) throw new AppError('OPERATION_CONFLICT', '操作编号已属于其他执行身份或任务。', 409);
    if (row.fingerprint !== fingerprint) throw new AppError('OPERATION_CONFLICT', '同一操作编号已经用于不同的修改。', 409);
    return { operationId: command.operationId, revision: row.revision };
  }

  prepare(input: unknown, identity?: { actor: 'agent'; taskId: string } & Origin, reuse?:string): PreparedCommand | Receipt {
    return this.prepareCommand(input, { identity, reuse });
  }

  /** Recovery is only called after deriving the inverse changes from stored history. */
  prepareRecovery(input: WorkspaceCommand, recovery: NonNullable<HistoryRecord['recovery']>) {
    return this.prepareCommand(input, { recovery });
  }

  private prepareCommand(input: unknown, options: PrepareOptions): PreparedCommand | Receipt {
    const result = this.prepareWrite(input, options);
    if ('directory' in result) invalid('完整准备缺少工作区状态。');
    return result;
  }

  private prepareWrite(input: unknown, options: PrepareOptions | 'direct'): PreparedCommand | PreparedEdit | Receipt {
    const { identity, recovery, reuse } = options === 'direct' ? {} : options;
    const command = commandSchema.parse(input);
    const attachments = command.changes.filter(row => row.type === 'resource.put' && row.blobHash).length;
    if (attachments > 10000 || command.changes.length - attachments > 1000) invalid('单次最多导入一万份空间资料和一千项普通修改。');
    const fingerprint = hash(canonical(recovery ? { command, recovery } : command));
    const prior = this.prior(command, fingerprint, identity);
    if (prior) return prior;
    // Only execute() consumes the result privately. Agent authorization, recovery and
    // public prepare() callers need a complete candidate even for a single change.
    const plan = options === 'direct' ? this.queries.editDependencies(command) : undefined;
    const before = plan && 'editRevision' in plan ? plan : this.read(false);
    const revision = 'editRevision' in before ? before.editRevision : before.revision;
    if (revision !== command.baseRevision) throw new AppError('VERSION_CONFLICT', '资料已改变，请读取当前版本后重新准备修改。', 409);
    const visibility = command.changes.length === 1 && command.changes[0]?.type === 'world.set-deleted';
    const deleted = new Set(before.worlds.filter(world => world.deleted).map(world => world.id));
    const checkOwner = (owner: string | undefined) => {
      if (owner && deleted.has(owner)) throw new AppError('WORLD_DELETED', '此世界已删除。请先恢复再编辑。', 409);
    };
    if (!visibility) checkOwner(command.worldId);
    const scoped = 'editRevision' in before || visibility || isOrdinaryUpdate(command, before);
    const state = structuredClone(before);
    const now = new Date().toISOString();
    const touch = new Set<string>();
    const versions: ResourceVersion[] = [];
    const byResource = new Map(state.resources.map(row => [row.id, row]));
    // An ordinary create must never reuse a retired id. For a restore, prove
    // that the last transition was a deletion within this exact history range.
    const retired = new Map<string, ContentObject | Definition | Resource>();
    if (recovery) {
      const selected = new Set(recovery.operations);
      const seen = new Set<string>();
      for (const row of this.history()) for (const d of row.changes) {
        if (seen.has(d.id) || d.collection === 'worlds') continue;
        seen.add(d.id);
        if (d.after !== null || !selected.has(row.operationId)) continue;
        const old = d.before as ContentObject | Definition | Resource;
        const owner = 'scope' in old ? old.scope : old.worldId;
        if (owner !== command.worldId && owner !== 'global') continue;
        const type = this.db.prepare('SELECT collection FROM core_identities WHERE id=?').pluck().get(d.id);
        if (type === d.collection) retired.set(d.id, old);
      }
    }
    const historical = new Set(state.resourceVersions.map(row => row.id));
    const used = new Set<string>();
    const upsert = <T extends { id: string }>(list: T[], item: T) => { const index = list.findIndex(o => o.id === item.id); if (index < 0) list.push(item); else list[index] = item; };
    const remove = <T extends { id: string }>(list: T[], id: string) => { const index = list.findIndex(o => o.id === id); if (index < 0) invalid('要删除的内容不存在。'); list.splice(index, 1); };
    const checkBusinessFields = (fields: Record<string, unknown[]>) => {
      if (Object.keys(fields).some(fid => fid.startsWith('sys.'))) invalid('身份、用途和时间版本字段由系统维护。');
    };
    for (const change of command.changes) {
      const itemId = change.type === 'definition.put' ? change.definition.id : change.id;
      const family = change.type.split('.')[0];
      const key = `${family}:${itemId}`;
      if (used.has(key)) invalid('同一命令对同一对象只允许一份完整修改。');
      used.add(key);
      switch (change.type) {
        case 'world.create': {
          if (state.worlds.some(w => w.id === change.id) || state.objects.some(o => o.id === change.id)) invalid('世界身份已存在。');
          state.worlds.push({ id: change.id, rootId: change.id });
          state.objects.push({ id: change.id, worldId: change.id, fields: { 'sys.kind': ['world'] } });
          touch.add(change.id); break;
        }
        case 'world.set-deleted': {
          if (identity || command.worldId !== change.id || command.changes.length !== 1)
            invalid('删除或恢复世界必须由用户单独确认。');
          const world = state.worlds.find(item => item.id === change.id);
          if (!world) throw new AppError('NOT_FOUND', '没有找到此世界。', 404);
          if (change.deleted) world.deleted = true;
          else delete world.deleted;
          break;
        }
        case 'definition.put': {
          const previous = state.definitions.find(d => d.id === change.definition.id);
          const deleted = retired.get(change.definition.id);
          if (deleted && (!('scope' in deleted) || deleted.scope !== change.definition.scope)) invalid('恢复字段的归属不匹配。');
          const scope = change.definition.scope ?? previous?.scope ?? command.worldId;
          if (!scope) invalid('新增字段需要当前世界，或明确选择全局归属。');
          if (change.definition.id.startsWith('sys.') || change.definition.system) {
            if (!previous?.system) invalid('不能创建额外的系统字段。');
            const { name: _n, comment: _c, ...next } = { ...change.definition, scope };
            const { version: _v, name: _pn, comment: _pc, ...old } = previous;
            if (canonical(next) !== canonical(old)) invalid('不能修改系统字段的职责、类型或约束。');
          }
          if (previous && previous.scope !== scope) invalid('不能直接改变已有定义的归属，请显式建立和迁移字段。');
          upsert(state.definitions, { ...change.definition, scope, version: (previous?.version ?? deleted?.version ?? 0) + 1 }); break;
        }
        case 'definition.delete':
          if (change.id.startsWith('sys.')) invalid('系统字段不能删除。');
          remove(state.definitions, change.id); break;
        case 'object.create':
          if (change.kind === 'world') invalid('世界根对象通过世界创建命令生成。');
          if (state.objects.some(o => o.id === change.id)) invalid('对象身份已经存在。');
          if (retired.has(change.id)) {
            const old = retired.get(change.id)!;
            if (!('fields' in old) || old.worldId !== change.worldId || kindOf(old) !== change.kind) invalid('恢复条目的身份不匹配。');
          }
          checkBusinessFields(change.fields);
          state.objects.push({ id: change.id, worldId: change.worldId, fields: { ...change.fields, 'sys.kind': [change.kind] } }); touch.add(change.id); break;
        case 'object.update': {
          const object = state.objects.find(o => o.id === change.id);
          if (!object) invalid('要修改的对象不存在。');
          checkBusinessFields(change.set ?? {});
          if (change.unset?.some(fid => fid.startsWith('sys.'))) invalid('系统字段不能移除。');
          object.fields = editedFields(object, change);
          touch.add(object.id); break;
        }
        case 'object.delete': {
          const object = state.objects.find(o => o.id === change.id);
          if (!object || kindOf(object) === 'world') invalid('不能以条目删除操作删除世界根对象。');
          remove(state.objects, change.id); break;
        }
        case 'resource.put': {
          const previous = byResource.get(change.id);
          if (previous && previous.worldId !== change.worldId) invalid('资源不能直接改属其他世界。');
          if (!change.path || change.path.includes('\\') || change.path.includes('\0') || change.path.split('/').some(part => !part || part === '.' || part === '..' || part.includes(':'))) invalid('资源需要世界内的相对逻辑路径。');
          // Agent reuse is supplied only after re-compiling a reviewed file operation.
          // Never trust a client-provided attachment hash or an unattached upload.
          if (change.blobHash && identity) {
            const source=reuse && byResource.get(reuse);
            if (!source || !source.space || source.worldId!==command.worldId || command.changes.length!==1)
              invalid('需要核对已授权的原件。');
            const original=this.queries.resourceVersion(source.worldId,source.id,source.version);
            if (original.chunked===undefined || original.hash!==change.blobHash || original.mime!==change.mime)
              invalid('分块原件版本有变化。');
          }
          if (change.blobHash && (change.worldId !== command.worldId || change.content || change.space !== true || previous?.space === false)) {
            invalid('分块原件只允许用户在空间中保存。');
          }
          const bytes = Buffer.from(change.content, 'base64');
          if (bytes.toString('base64') !== change.content || bytes.length > 1_000_000) invalid('资源内容不是有效Base64，或超过本阶段1MB上限。');
          const restored = retired.get(change.id);
          if (restored && (!('path' in restored) || restored.worldId !== change.worldId)) invalid('恢复资源的归属不匹配。');
          if (!previous && historical.has(change.id) && !restored) invalid('历史资源身份不可重新使用。');
          const version = (previous?.version ?? restored?.version ?? 0) + 1;
          const next = { id: change.id, worldId: change.worldId, path: change.path, version, space: change.space ?? previous?.space ?? true };
          if (previous) Object.assign(previous, next);
          else state.resources.push(next);
          const saved = { id: change.id, version, mime: change.mime, content: change.content, hash: change.blobHash ?? createHash('sha256').update(bytes).digest('hex'),
            ...(change.blobHash ? { chunked: this.blobs.size(change.worldId, change.blobHash) } : {}) };
          versions.push(saved);
          state.resourceVersions.push(saved); break;
        }
        case 'resource.delete': remove(state.resources, change.id); break;
      }
    }
    if ('revision' in state && !scoped) for (const id of synchronizeRelations(state)) touch.add(id);
    for (const id of touch) {
      const object = state.objects.find(o => o.id === id)!;
      const restored = retired.get(id);
      const old = before.objects.find(o => o.id === id) ?? (restored && 'fields' in restored ? restored : undefined);
      object.fields['sys.id'] = [id]; object.fields['sys.created'] = old?.fields['sys.created'] ?? [now];
      object.fields['sys.updated'] = [now]; object.fields['sys.version'] = [(old ? objectVersion(old) : 0) + 1];
    }
    const references = 'revision' in state && !scoped ? validateState(state)
      : validateObjects(state, state.objects.filter(object => touch.has(object.id)));
    const changes: Difference[] = [];
    for (const collection of ['worlds', 'definitions', 'objects', 'resources'] as const) {
      const previous = new Map<string, unknown>(before[collection].map(row => [row.id, row]));
      const next = new Map<string, unknown>(state[collection].map(row => [row.id, row]));
      for (const id of new Set([...previous.keys(), ...next.keys()])) {
        const a = previous.get(id) ?? null, b = next.get(id) ?? null;
        if (canonical(a) === canonical(b)) continue;
        if (recovery && a === null && !retired.has(id)) invalid('恢复未能核实历史身份。');
        if (deleted.size && collection !== 'worlds') {
          const owner = (row: unknown) => (row as { worldId?: string; scope?: string } | null)?.[collection === 'definitions' ? 'scope' : 'worldId'];
          checkOwner(owner(a));
          checkOwner(owner(b));
        }
        changes.push({ collection, id, before: a, after: b });
      }
    }
    for (const change of changes) if (change.before === null && change.collection !== 'worlds' && !retired.has(change.id) && this.db.prepare('SELECT 1 FROM core_identities WHERE id=?').get(change.id)) invalid('历史身份不可重新使用。');
    const write = { command, fingerprint, changes, references, versions, identity, recovery };
    const result = 'editRevision' in state
      ? { ...write, directory: { objects:state.objects.filter(o => touch.has(o.id)), definitions:state.definitions }, referenceOwners:[...touch] }
      : { ...write, state, referenceOwners: scoped ? [...touch] : undefined };
    const freeze = (value: unknown) => {
      if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); }
    };
    freeze(result); this.prepared.add(result);
    return result;
  }

  execute(input: unknown): Receipt {
    return this.persist(this.prepareWrite(input, 'direct'));
  }
  commit(prepared: PreparedCommand | Receipt): Receipt {
    return this.persist(prepared);
  }
  private persist(prepared: PreparedCommand | PreparedEdit | Receipt): Receipt {
    if (!('command' in prepared)) return prepared;
    if (!this.prepared.has(prepared)) invalid('准备结果不属于当前修改入口，请重新准备。');
    const { command, fingerprint, changes, references, referenceOwners, versions, identity } = prepared;
    const directory = 'state' in prepared ? prepared.state : prepared.directory;
    if ('directory' in prepared && changes.some(c=>c.collection!=='objects' || !prepared.referenceOwners.includes(c.id)))
      invalid('局部提交超出了已加载对象的范围。');
    const result = this.db.transaction(() => {
      const prior = this.prior(command, fingerprint, identity);
      if (prior) return prior;
      const current = (this.db.prepare('SELECT revision FROM core_meta WHERE id=1').get() as { revision: number }).revision;
      if (current !== command.baseRevision) throw new AppError('VERSION_CONFLICT', '准备期间资料已更新，修改没有应用。', 409);
      const table = { worlds: 'core_worlds', definitions: 'core_definitions', objects: 'core_objects', resources: 'core_resources' };
      for (const change of changes) {
        if (change.before === null && change.collection !== 'worlds' && !prepared.recovery)
          this.db.prepare('INSERT INTO core_identities VALUES (?,?)').run(change.id, change.collection);
        if (change.after === null) this.db.prepare(`DELETE FROM ${table[change.collection]} WHERE id=?`).run(change.id);
        else this.db.prepare(`INSERT INTO ${table[change.collection]} (id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`).run(change.id, JSON.stringify(change.after));
      }
      if (versions.some(v=>v.chunked !== undefined)) requireChunkReader(this.db);
      for (const version of versions) {
        if (version.chunked !== undefined) this.blobs.attach(command.worldId!, version.hash);
        this.queries.saveVersion(version);
      }
      this.queries.syncDirectory(directory.objects, directory.definitions, changes);
      this.fault?.('afterRows');
      if (referenceOwners) {
        const removeReferences = this.db.prepare('DELETE FROM core_references WHERE ownerId=?');
        for (const id of referenceOwners) removeReferences.run(id);
      } else this.db.prepare('DELETE FROM core_references').run();
      for (const ref of references) this.db.prepare('INSERT OR IGNORE INTO core_references VALUES (?,?,?,?)').run(ref.ownerId, ref.fieldId, ref.targetId, ref.kind);
      this.fault?.('beforeHistory');
      const revision = current + 1;
      const record: HistoryRecord = { operationId: command.operationId, revision, ...(prepared.recovery ? { recovery: prepared.recovery } : {}), baseRevision: current, actor: identity?.actor ?? 'user', ...identity, worldId: command.worldId, createdAt: new Date().toISOString(), changes };
      this.db.prepare('INSERT INTO core_history VALUES (?,?,?,?)').run(revision, command.operationId, fingerprint, JSON.stringify(record));
      this.queries.recordHistory(record);
      this.db.prepare('UPDATE core_meta SET revision=? WHERE id=1').run(revision);
      return { operationId: command.operationId, revision };
    }).immediate();
    this.fault?.('afterCommit');
    this.notify();
    return result;
  }
}
