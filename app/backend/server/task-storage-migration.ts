import type Database from 'better-sqlite3';
import type { AgentTask } from '../../contracts/collaboration.ts';
import type { DemoTask } from '../../contracts/demo.ts';
import { demoCompletion, demoPreview, repairLegacyDemoPrefix, type DemoPhase } from './demo-progress.ts';
import { WORKSPACE_DB_VERSION, WorkspaceReads } from './workspace-reads.ts';
import { creationBaseline } from './creation-baseline.ts';

const identity = `thread_id TEXT NOT NULL, checkpoint_ns TEXT NOT NULL DEFAULT '', checkpoint_id TEXT NOT NULL`;
const checkpointSql = `CREATE TABLE checkpoints (${identity}, parent_checkpoint_id TEXT, type TEXT, checkpoint BLOB, metadata BLOB,
  PRIMARY KEY(thread_id,checkpoint_ns,checkpoint_id))`;
const writeFields = 'idx INTEGER NOT NULL, channel TEXT NOT NULL, type TEXT, value BLOB';
const taskPath = "task_path TEXT NOT NULL DEFAULT ''";
const writeSql = (fields: string) => `CREATE TABLE writes (${identity}, task_id TEXT NOT NULL, ${fields},
  PRIMARY KEY(thread_id,checkpoint_ns,checkpoint_id,task_id,idx))`;
const normalizeSql = (sql: string) => sql.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1');

function reject(object: string, reason: string): never {
  throw new Error(`任务存储升级已停止（${object}）。${reason}`);
}

function tableExists(db: Database.Database, name: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function verifyLegacyTables(db: Database.Database) {
  const names = ['checkpoints', 'writes'] as const;
  const objects = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master").all() as { type: string; name: string; tbl_name: string; sql: string | null }[];
  const legacy = objects.filter(item => names.some(name => item.tbl_name.toLowerCase() === name || item.name.toLowerCase() === name));
  if (!legacy.length) return false;
  const expected = { checkpoints: [checkpointSql], writes: [writeSql(writeFields), writeSql(`${taskPath}, ${writeFields}`), writeSql(`${writeFields}, ${taskPath}`)] };
  for (const name of names) {
    const sql = legacy.find(item => item.name === name && item.type === 'table')?.sql;
    if (!sql || !expected[name].some(item => normalizeSql(item) === normalizeSql(sql))) reject(name, '旧表结构无法确认。');
  }
  const unexpected = legacy.find(item => !(item.type === 'table' && names.some(name => name === item.name) ||
    item.type === 'index' && names.some(name => item.tbl_name === name && item.name === `sqlite_autoindex_${name}_1`) && item.sql === null));
  if (unexpected) reject(unexpected.name, '存在无法确认的旧表、索引或触发器。');
  const referenced = objects.find(item => !legacy.includes(item) && item.sql && /\b(?:checkpoints|writes)\b/i.test(item.sql));
  if (referenced) reject(referenced.name, '仍有数据库对象引用旧表。');

  const threads = db.prepare('SELECT DISTINCT thread_id,checkpoint_ns FROM checkpoints UNION SELECT DISTINCT thread_id,checkpoint_ns FROM writes')
    .all() as { thread_id: string; checkpoint_ns: string }[];
  for (const { thread_id, checkpoint_ns } of threads) {
    const demo = 'demo-task:', agent = 'agent-task:';
    const owner = thread_id.startsWith(demo) ? ['demo_tasks', demo] : thread_id.startsWith(agent) ? ['agent_tasks', agent] : undefined;
    if (checkpoint_ns !== '' || !owner || !tableExists(db, owner[0]!) ||
      !db.prepare(`SELECT 1 FROM ${owner[0]} WHERE id=?`).get(thread_id.slice(owner[1]!.length))) reject(thread_id, '检查点没有可确认的业务任务或命名空间。');
  }
  return true;
}

function demoPhase(db: Database.Database, task: Pick<DemoTask, 'id' | 'prompt' | 'status' | 'step'>, reply: string | null, legacy: boolean): DemoPhase {
  if (task.status === 'completed') return 'done';
  const preview = demoPreview(task.prompt);
  const finished = demoCompletion(task.prompt);
  if (reply === null || !finished.startsWith(reply)) reject(task.id, '演示回复缺失，或与当前任务的已知前缀不一致。');
  if (task.status === 'waiting') {
    if (reply !== preview) reject(task.id, '待继续的演示任务缺少第一段完整回复。');
    return 'approval';
  }
  const finishStep = task.step === '3 / 3 · 接续原任务并完成' || reply.length > preview.length;
  const thread = `demo-task:${task.id}`;
  const progress = legacy ? db.prepare(`SELECT max(CASE channel WHEN 'branch:to:finish' THEN 2 WHEN 'branch:to:wait_for_user' THEN 1 ELSE 0 END) AS phase
    FROM writes WHERE thread_id=?`).get(thread) as { phase: number | null } : undefined;
  const phase = finishStep || progress?.phase === 2 ? 'finish' : progress?.phase === 1 ? 'approval' : 'preview';
  if (phase !== 'preview' && !reply.startsWith(preview)) reject(task.id, '旧检查点已越过第一段，业务回复仍缺失。');
  if (!['running', 'interrupted', 'failed'].includes(task.status)) reject(task.id, '演示任务状态无法识别。');
  return phase;
}

/** Runs inside the same transaction as the workspace schema upgrade. */
export function migrateTaskStorage(db: Database.Database) {
  if (db.pragma('user_version', { simple: true }) === WORKSPACE_DB_VERSION) return;
  const legacy = verifyLegacyTables(db);
  if (tableExists(db, 'demo_tasks')) {
    db.exec("ALTER TABLE demo_tasks ADD COLUMN phase TEXT NOT NULL DEFAULT 'preview' CHECK(phase IN ('preview','approval','finish','done'))");
    const tasks = db.prepare(`SELECT t.id,t.prompt,t.status,t.step,m.text AS reply FROM demo_tasks t
      LEFT JOIN demo_messages m ON m.id=t.id||':assistant' AND m.role='assistant'`)
      .all() as (Pick<DemoTask, 'id' | 'prompt' | 'status' | 'step'> & { reply: string | null })[];
    const save = db.prepare('UPDATE demo_tasks SET phase=?,status=?,step=? WHERE id=?');
    const saveReply = db.prepare('UPDATE demo_messages SET text=? WHERE id=?');
    for (const task of tasks) {
      const repaired = task.status !== 'completed' && task.reply !== null ? repairLegacyDemoPrefix(demoCompletion(task.prompt), task.reply, 6) : undefined;
      const phase = demoPhase(db, task, repaired ?? task.reply, legacy);
      if (repaired !== undefined && repaired !== task.reply) saveReply.run(repaired, `${task.id}:assistant`);
      save.run(phase, phase === 'approval' ? 'waiting' : task.status, phase === 'approval' ? '2 / 3 · 已保存进度，等待继续' : task.step, task.id);
    }
  }
  if (tableExists(db, 'agent_tasks')) {
    const workspace = new WorkspaceReads(db);
    const rows = db.prepare('SELECT id,data FROM agent_tasks').all() as { id: string; data: string }[];
    const save = db.prepare('UPDATE agent_tasks SET data=? WHERE id=?');
    let changed = false;
    for (const row of rows) {
      const task = JSON.parse(row.data) as AgentTask;
      if (task.id !== row.id) reject(row.id, '协作记录的任务编号不一致。');
      const patch: Partial<AgentTask> = {};
      if (task.conversation && !task.conversation.reply && task.creationBaseline === undefined &&
          !['completed', 'cancelled', 'conflict'].includes(task.status) && !(task.status === 'failed' && task.retryable === false)) {
        let entry: ReturnType<WorkspaceReads['entry']>;
        try { entry = workspace.entry(task.conversation.worldId, task.conversation.worldId); }
        catch { reject(task.id, '无法定位旧构思任务的世界根条目。'); }
        const updated = Date.parse(String(entry.object.fields['sys.updated']?.[0]));
        if (!Number.isFinite(updated) || !(updated < Date.parse(task.createdAt))) reject(task.id, '无法确认旧构思任务原先获准的蓝图版本。');
        const definitions = db.prepare(`SELECT json_extract(change.value,'$.id') AS id FROM core_history h, json_each(h.data,'$.changes') change
          WHERE json_extract(h.data,'$.createdAt') >= ? AND json_extract(change.value,'$.collection') = 'definitions'
          AND EXISTS(SELECT 1 FROM json_each(change.value,'$.before.marks') WHERE value='body')
              <> EXISTS(SELECT 1 FROM json_each(change.value,'$.after.marks') WHERE value='body')`).all(task.createdAt) as { id: string }[];
        if (definitions.some(({ id }) => Object.hasOwn(entry.object.fields, id))) reject(task.id, '旧构思任务创建后正文标记有变化，无法确认原蓝图版本。');
        patch.creationBaseline = creationBaseline(entry);
      }
      if (task.status === 'interrupted' && task.needed?.length) {
        const blocked = task.needed.some(item => !item.protection && task.policy?.permissions[item.operation] === 'deny');
        Object.assign(patch, { status: blocked ? 'blocked' : 'waiting', step: '尚未应用，等待用户决定授权范围', partialReply: undefined });
      }
      if (!Object.keys(patch).length) continue;
      save.run(JSON.stringify({ ...task, ...patch, version: task.version + 1 }), task.id);
      changed = true;
    }
    if (changed && tableExists(db, 'agent_meta')) db.exec('UPDATE agent_meta SET eventId=eventId+1 WHERE id=1');
  }
  if (legacy) db.exec('DROP TABLE writes; DROP TABLE checkpoints');
  db.pragma('user_version = ' + WORKSPACE_DB_VERSION);
}
