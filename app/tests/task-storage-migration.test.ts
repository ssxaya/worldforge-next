import { deepEqual, equal, rejects, throws } from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import type { AgentTask, Policy } from '../contracts/collaboration.ts';
import { demoCompletion, demoPreview } from '../backend/server/demo-progress.ts';
import { createApplication } from '../backend/server/http.ts';
import { DemoTasks } from '../backend/server/tasks.ts';
import { command, newWorld } from '../client/wiki.ts';

const legacySchema = `
  ALTER TABLE demo_tasks DROP COLUMN phase;
  PRAGMA user_version=3;
  CREATE TABLE checkpoints(thread_id TEXT NOT NULL, checkpoint_ns TEXT NOT NULL DEFAULT '', checkpoint_id TEXT NOT NULL,
    parent_checkpoint_id TEXT, type TEXT, checkpoint BLOB, metadata BLOB, PRIMARY KEY(thread_id,checkpoint_ns,checkpoint_id));
  CREATE TABLE writes(thread_id TEXT NOT NULL, checkpoint_ns TEXT NOT NULL DEFAULT '', checkpoint_id TEXT NOT NULL, task_id TEXT NOT NULL,
    idx INTEGER NOT NULL, channel TEXT NOT NULL, type TEXT, value BLOB, PRIMARY KEY(thread_id,checkpoint_ns,checkpoint_id,task_id,idx));
  ALTER TABLE writes ADD COLUMN task_path TEXT NOT NULL DEFAULT '';
`;

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), 'worldforge-task-storage-'));
  const app = await createApplication({ dataDir: dir, tickMs: 0 });
  return { dir, app, open: () => new Database(path.join(dir, 'worldforge.sqlite')), cleanup: () => rm(dir, { recursive: true, force: true }) };
}

function checkpoint(db: Database.Database, thread: string, branch: string) {
  db.prepare("INSERT INTO checkpoints VALUES (?, '', '1', NULL, 'json', ?, ?)")
    .run(thread, Buffer.from(JSON.stringify({ v: 1, id: '1', channel_values: {} })), Buffer.from('{}'));
  db.prepare("INSERT INTO writes(thread_id,checkpoint_ns,checkpoint_id,task_id,idx,channel,type,value) VALUES (?,'','1','node',0,?,'json',?)")
    .run(thread, branch, Buffer.from('null'));
}

async function waitFor(check: () => boolean) {
  for (let tries = 0; tries < 400; tries++) {
    if (check()) return;
    await delay(5);
  }
  throw new Error('等待任务状态超时。');
}

test('version 3 upgrades old authorization and demo progress and reconciles an already committed operation once', async () => {
  const f = await fixture();
  let app = f.app;
  try {
    const { worldId, command: create } = newWorld(app.workspace.read(), '旧任务世界', '');
    app.workspace.execute(create);
    const state = app.workspace.read(false);
    const title = state.definitions.find(item => item.marks.includes('title'))!.id;
    const sessionId = crypto.randomUUID(), waitingId = crypto.randomUUID(), committedId = crypto.randomUUID(), demoId = crypto.randomUUID();
    const write = { ...command(state, worldId, [{ type: 'object.update', id: worldId, set: { [title]: ['已成功提交'] } }]), operationId: committedId };
    const receipt = app.workspace.commit(app.workspace.prepare(write, { actor: 'agent', taskId: committedId }));
    const policy: Policy = { configured: true, version: 1, initiative: 'respond', contribution: 'organize', permissions:
      { read: 'ask', create: 'ask', modify: 'allow', delete: 'deny', save: 'allow', apply: 'allow' } };
    const worldBeforeUpgrade = app.workspace.read();
    const historyBeforeUpgrade = app.workspace.history();
    await app.close();
    const db = f.open();
    try {
      db.exec(legacySchema);
      const now = new Date().toISOString();
      db.prepare('INSERT INTO agent_sessions VALUES (?, ?)').run(sessionId, JSON.stringify({ id: sessionId, name: '旧会话', policy }));
      const task = { sessionId, title: '旧计划', status: 'interrupted', step: '进度已保存', version: 5, policy,
        grants: [], needed: [], reads: [], createdAt: now, updatedAt: now } as const;
      const read = { kind: 'object' as const, id: worldId };
      const waiting: AgentTask = { ...task, grants: [], id: waitingId, intent: 'read', reads: [read], needed: [
        { key: `read:{"id":"${worldId}","kind":"object"}`, operation: 'read', target: read } ] };
      const commit: AgentTask = { ...task, reads: [], grants: [], needed: [], id: committedId, intent: 'change', command: write, status: 'running' };
      const insert = db.prepare('INSERT INTO agent_tasks VALUES (?, ?)');
      for (const item of [waiting, commit]) insert.run(item.id, JSON.stringify(item));
      checkpoint(db, `agent-task:${waitingId}`, '__interrupt__');
      checkpoint(db, `agent-task:${committedId}`, 'branch:to:apply');
      const prompt = '旧任务进入完成阶段';
      db.prepare('INSERT INTO demo_tasks VALUES (?,?,?,?,?,?,?)').run(demoId, prompt, 'interrupted', '程序已中断，请点击继续', null, now, now);
      db.prepare('INSERT INTO demo_messages(id,role,text,createdAt) VALUES (?,?,?,?)').run(`${demoId}:assistant`, 'assistant', demoPreview(prompt), now);
      checkpoint(db, `demo-task:${demoId}`, 'branch:to:finish');
    } finally { db.close(); }

    app = await createApplication({ dataDir: f.dir, tickMs: 0 });
    equal(app.store.db.pragma('user_version', { simple: true }), 4);
    deepEqual(app.store.db.prepare("SELECT name FROM sqlite_master WHERE tbl_name IN ('checkpoints','writes')").all(), []);
    deepEqual(app.workspace.read(), worldBeforeUpgrade);
    deepEqual(app.workspace.history(), historyBeforeUpgrade);
    equal(app.collaboration.task(waitingId).status, 'waiting');
    equal(app.collaboration.task(committedId).status, 'interrupted');
    const action = (type: string, id: string) => app.collaboration.action({ type, id, expectedVersion: app.collaboration.task(id).version });
    throws(() => action('task.resume', waitingId), /先明确授权/);
    action('task.approve', waitingId);
    await waitFor(() => app.collaboration.task(waitingId).status === 'completed');
    action('task.resume', committedId);
    await waitFor(() => app.collaboration.task(committedId).status === 'completed');
    deepEqual(app.collaboration.task(committedId).receipt, receipt);
    deepEqual(app.workspace.history(), historyBeforeUpgrade);
    const demo = new DemoTasks(app.store, 0);
    demo.resume(demoId);
    await waitFor(() => app.store.task(demoId).status === 'completed');
    equal(app.store.reply(demoId), demoCompletion(app.store.task(demoId).prompt));
    await demo.stop();
    await app.close();
    app = await createApplication({ dataDir: f.dir });
    deepEqual(app.collaboration.task(committedId).receipt, receipt);
    equal(app.store.task(demoId).status, 'completed');
    deepEqual(app.store.db.prepare("SELECT name FROM sqlite_master WHERE tbl_name IN ('checkpoints','writes')").all(), []);
  } finally { await app.close(); await f.cleanup(); }
});

test('a failed upgrade preserves old tables and can retry after an unknown thread is resolved', async () => {
  const f = await fixture();
  await f.app.close();
  try {
    const id = crypto.randomUUID(), prompt = 'a😀';
    const db = f.open();
    try {
      db.exec(legacySchema);
      const now = new Date().toISOString();
      db.prepare('INSERT INTO demo_tasks VALUES (?,?,?,?,?,?,?)').run(id, prompt, 'running', '1 / 3 · 保存输入并生成演示回复', null, now, now);
      db.prepare('INSERT INTO demo_messages(id,role,text,createdAt) VALUES (?,?,?,?)').run(`${id}:assistant`, 'assistant', demoPreview(prompt).slice(0, 5) + '\ufffd', now);
      checkpoint(db, `demo-task:${id}`, 'branch:to:prepare');
      checkpoint(db, 'unattributed-thread', 'branch:to:prepare');
    } finally { db.close(); }
    await rejects(createApplication({ dataDir: f.dir }), /unattributed-thread/);
    const before = f.open();
    try {
      equal(before.pragma('user_version', { simple: true }), 3);
      equal(before.prepare('SELECT count(*) n FROM checkpoints').pluck().get(), 2);
      equal(before.prepare('SELECT count(*) n FROM writes').pluck().get(), 2);
      equal(before.prepare("SELECT count(*) n FROM pragma_table_info('demo_tasks') WHERE name='phase'").pluck().get(), 0);
      before.exec("DELETE FROM checkpoints WHERE thread_id='unattributed-thread'; DELETE FROM writes WHERE thread_id='unattributed-thread'");
    } finally { before.close(); }
    const app = await createApplication({ dataDir: f.dir });
    const demo = new DemoTasks(app.store, 0);
    try {
      equal(app.store.task(id).status, 'interrupted');
      equal(app.store.reply(id), demoPreview(prompt).slice(0, 5));
      demo.resume(id);
      await waitFor(() => app.store.task(id).status === 'waiting');
      equal(app.store.reply(id), demoPreview(prompt));
    } finally { await demo.stop(); await app.close(); }
  } finally { await f.cleanup(); }
});

test('a same-name table with an unknown definition is left intact', async () => {
  const f = await fixture();
  await f.app.close();
  try {
    const db = f.open();
    try { db.exec(legacySchema.replace('value BLOB, PRIMARY KEY', 'value BLOB CHECK(length(value) < 255), PRIMARY KEY')); }
    finally { db.close(); }
    await rejects(createApplication({ dataDir: f.dir }), /writes.*旧表结构无法确认/);
    const before = f.open();
    try {
      equal(before.pragma('user_version', { simple: true }), 3);
      equal(before.prepare("SELECT instr(sql,'CHECK(length(value) < 255)') > 0 FROM sqlite_master WHERE name='writes'").pluck().get(), 1);
    } finally { before.close(); }
  } finally { await f.cleanup(); }
});
