// Run with tsx from app/. No option accepts a user database or a service URL.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import Database from 'better-sqlite3';
import { createApplication } from '../backend/server/http.ts';
import { WorkspaceRepository } from '../backend/server/workspace.ts';
import { makeExample } from '../backend/core/example.ts';
import { recover } from '../backend/server/recovery.ts';
import type { ContentObject, WorkspaceCommand } from '../contracts/workspace.ts';

const smoke = process.argv.includes('--smoke');
const full = process.argv.includes('--full');
function selectPath(repo: WorkspaceRepository) {
  if (full) repo.execute = input => repo.commit(repo.prepare(input));
}
const repeats = smoke ? 2 : 50;
const id = (i: number) => `00000000-0000-4000-8000-${i.toString(16).padStart(12,'0')}`;
const round = (n: number) => Math.round(n * 1000) / 1000;
function stats(values: number[]) {
  const sorted = values.slice(5).sort((a,b) => a-b);
  assert.equal(sorted.length, repeats);
  return { median: round((sorted[repeats/2-1]! + sorted[repeats/2]!) / 2), p95: round(sorted[Math.ceil(repeats*0.95)-1]!) };
}
function measure(run: () => unknown, count = repeats + 5) {
  return Array.from({ length: count }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  });
}

async function sample(dir: string, extra: number) {
  const seed = await createApplication({ dataDir: dir });
  const { ids, command } = makeExample(0);
  const a = ids.worldA!, b = ids.worldB!, score = ids.score!, alice = ids.alice!;
  const path = join(dir,'worldforge.sqlite');
  const seedStarted = performance.now();
  try {
    seed.workspace.execute(command);
    const db = seed.store.db;
    const object = db.prepare('INSERT INTO core_objects(id,data) VALUES (?,?)');
    const identity = db.prepare("INSERT INTO core_identities VALUES (?,'objects')");
    const definitions = seed.workspace.read(false).definitions;
    // Bulk-load unrelated current rows, without manufacturing one history record per row.
    db.transaction(() => {
      const batch: ContentObject[] = [];
      function flush() {
        seed.workspace.queries.syncDirectory(batch, definitions, batch.map(row => ({
          collection:'objects', id:row.id, before:null, after:row,
        })));
        batch.length = 0;
      }
      for (let i=0; i<1000+extra; i++) {
        const key = id(i);
        const row = { id:key, worldId:i<1000 ? a : b, fields:{
          'sys.id':[key], 'sys.kind':['entry'], 'sys.version':[1],
          'sys.created':['2026-01-01T00:00:00Z'], 'sys.updated':['2026-01-01T00:00:00Z'],
          [ids.name!]:['人物'+i], [score]:[i%100],
        }};
        object.run(key, JSON.stringify(row));
        identity.run(key);
        batch.push(row);
        if (batch.length === 1000) flush();
      }
      if (batch.length) flush();
      const task = db.prepare('INSERT INTO agent_tasks(id,data) VALUES (?,?)');
      for (let i=0;i<1000;i++) task.run(id(i),JSON.stringify({
        id:id(i), sessionId:id(i%100), status:'completed', title:'任务'+i, version:1, intent:'change',
        step:'完成', createdAt:'', updatedAt:'', reads:[], grants:[], needed:[],
      }));
    })();
  } finally { await seed.close(); }
  const seedMs = round(performance.now()-seedStarted);
  const update = (baseRevision: number): WorkspaceCommand => ({
    operationId: crypto.randomUUID(), baseRevision, worldId:a,
    changes:[{type:'object.update', id:alice, set:{[score]:[23 + baseRevision%2]}}],
  });
  // Measure actual statement results. Verbose SQL truncates UUIDs and cannot be replayed.
  const sql: string[] = [];
  const trace = new Database(path, { verbose: line => sql.push(String(line)) });
  let objectRows = 0;
  const plans: unknown[] = [];
  try {
    const observed = new Proxy(trace, {
      get(target, key) {
        if (key !== 'prepare') {
          const value = Reflect.get(target, key, target);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return (query: string) => {
          const statement = target.prepare(query);
          if (!/^SELECT .*FROM core_objects\b/i.test(query)) return statement;
          return new Proxy(statement, {
            get(stmt, method) {
              if (method !== 'all' && method !== 'get') return Reflect.get(stmt, method, stmt);
              return (...params: unknown[]) => {
                const rows = stmt[method](...params);
                objectRows += Array.isArray(rows) ? rows.length : Number(rows !== undefined);
                plans.push(...target.prepare('EXPLAIN QUERY PLAN '+query).all(...params));
                return rows;
              };
            },
          });
        };
      },
    });
    const repo = new WorkspaceRepository(observed);
    selectPath(repo);
    trace.exec('BEGIN');
    sql.length=0;
    objectRows=0;
    plans.length=0;
    repo.execute(update(1));
    const recorded = sql.splice(0);
    trace.exec('ROLLBACK');
    assert(objectRows >= 1, 'No edited object observed');
    console.log(JSON.stringify({full,extra,seedMs,sqlCount:recorded.filter(s=>!s.startsWith('EXPLAIN')).length,objectRows,plans}));
  } finally { trace.close(); }

  const started = performance.now();
  const app = await createApplication({ dataDir: dir });
  const openMs = round(performance.now()-started);
  try {
    const { workspace, collaboration } = app;
    selectPath(workspace);
    const db = app.store.db;
    const q = workspace.queries;
    const directory = stats(measure(()=>q.directory(a)));
    const detail = stats(measure(()=>q.entry(a,alice)));
    const reverse = db.prepare("SELECT ownerId FROM core_references WHERE targetId=? AND kind='object'");
    const inbound = stats(measure(()=>reverse.all(alice)));
    const range = db.prepare("SELECT id FROM core_objects WHERE worldId=? AND json_extract(data,?) BETWEEN 20 AND 29 ORDER BY id");
    const rangeMs = stats(measure(()=>range.all(a,`$.fields."${score}"[0]`)));
    const tasks = stats(measure(()=>collaboration.tasks()));
    const taskFind = stats(measure(()=>collaboration.tasks().find(t=>t.id===id(999))));
    const taskGet = stats(measure(()=>collaboration.task(id(999))));
    app.server.listen(0,'127.0.0.1');
    await once(app.server,'listening');
    const address = app.server.address();
    assert(address && typeof address==='object');
    const saveMs: number[] = [], httpMs: number[] = [];
    const execute = workspace.execute.bind(workspace);
    workspace.execute = input => {
      const start = performance.now();
      const receipt = execute(input);
      saveMs.push(performance.now()-start);
      return receipt;
    };
    for (let i=1; i<=repeats+5; i++) {
      const body = JSON.stringify(update(i));
      const start = performance.now();
      const res = await fetch(`http://127.0.0.1:${address.port}/api/core/commands`,{
        method:'POST',headers:{'content-type':'application/json'},body,
      });
      const data = await res.json() as {revision:number};
      assert.equal(data.revision,i+1,JSON.stringify(data));
      httpMs.push(performance.now()-start);
    }
    workspace.execute = execute;
    const revision = q.revision();
    const preview = measure(()=> {
      const result = recover(workspace, collaboration.read(), {worldId:a,operationId:crypto.randomUUID(),scope:{kind:'version',revision:revision-1}});
      assert(result.token, JSON.stringify(result.blockers));
    },1);
    const globalEdit = measure(()=>execute({operationId:crypto.randomUUID(),baseRevision:revision,worldId:a,
      changes:[{type:'definition.put',definition:{id:score,name:'年龄',scope:'global',type:'number',marks:[],constraints:{}}}]}),1);
    const size = (p:string) => existsSync(p) ? statSync(p).size : 0;
    console.log(JSON.stringify({ full,extra,repeats,openMs,directory,detail,inbound,rangeMs,tasks,taskFind,taskGet,
      save:stats(saveMs),http:stats(httpMs),preview:preview.map(round),globalEdit:globalEdit.map(round),
      processPeakKB:process.resourceUsage().maxRSS,dbBytes:size(path),walBytes:size(path+'-wal') }));
  } finally { await app.close(); }
}

const sizes = smoke ? [0] : [0,1000,10000,100000];
for (const size of sizes) {
  const dir = mkdtempSync(join(tmpdir(),'worldforge-benchmark-'));
  try { await sample(dir,size); }
  finally { rmSync(dir,{ recursive:true, force:true, maxRetries:3 }); }
}
