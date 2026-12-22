// Standalone SQLite experiment. No production migration or persistent database.
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import type { ContentObject } from '../contracts/workspace.ts';

const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
const entries: ContentObject[] = Array.from({length:10_000}, (_,i) => ({
  id:String(i), worldId:i%5===0?'B':'A', fields:{
    title:['人物'+i], age:[i%100], group:[{ref:'g'+(i%7)},{ref:'g'+(i%3)}],
    ...(i%2 ? {notes:[]} : {details:[null,false,0,'',{fraction:0.12345678901234567,tags:['甲','乙']}]})
  },
}));
entries.push({id:'r',worldId:'A',fields:{
  source:[{ref:'1'},{ref:'2'},{ref:'1'}],target:[{ref:'3'},{ref:'4'}],
  body:[{resource:'file',version:2}], config:[{fieldId:'age',defaults:[23]}],
}});
const bytes = () => Number(db.pragma('page_count',{simple:true}))*Number(db.pragma('page_size',{simple:true}));
function time(fn:()=>unknown) {
  const samples = Array.from({length:55},()=>{
    const t = performance.now();
    fn();
    return performance.now()-t;
  }).slice(5).sort((a,b)=>a-b);
  return {median:+((samples[24]!+samples[25]!)/2).toFixed(4),p95:+samples[47]!.toFixed(4)};
}

try {
  db.exec(`
    CREATE TABLE objects(id TEXT PRIMARY KEY, world TEXT NOT NULL, fields TEXT NOT NULL);
    CREATE INDEX world_objects ON objects(world,id);
    CREATE TABLE refs(owner TEXT, field TEXT, target TEXT, PRIMARY KEY(owner,field,target)) WITHOUT ROWID;
    CREATE INDEX inbound ON refs(target,field,owner);
  `);
  const object = db.prepare('INSERT INTO objects VALUES (?,?,?)');
  const ref = db.prepare('INSERT OR IGNORE INTO refs VALUES (?,?,?)');
  db.transaction(()=>{
    for (const o of entries) {
      object.run(o.id,o.worldId,JSON.stringify(o.fields));
      for (const key of ['group','source','target']) for (const v of o.fields[key]??[]) ref.run(o.id,key,(v as {ref:string}).ref);
    }
  })();
  db.exec('ANALYZE');
  const baseBytes = bytes();
  const expected = entries.filter(o=>o.worldId==='A' && o.fields.age?.some(v=>Number(v)>=23 && Number(v)<=27)
    && o.fields.group?.some(v=>(v as {ref:string}).ref==='g2')).map(o=>o.id).sort();
  function compare(sql:string) {
    db.exec('ANALYZE');
    const plan = db.prepare('EXPLAIN QUERY PLAN '+sql).all() as {detail:string}[];
    const stmt = db.prepare(sql).pluck();
    assert.deepEqual(stmt.all(),expected);
    return { ...time(()=>stmt.all()), plan:plan.map(row=>row.detail) };
  }
  // A generic numeric array test. Unlike a fixed first-element expression it supports multiple values.
  const raw = compare(`SELECT DISTINCT o.id FROM refs r JOIN objects o ON o.id=r.owner
    JOIN json_each(o.fields,'$.age') n WHERE r.field='group' AND r.target='g2' AND o.world='A'
    AND n.type IN ('integer','real') AND n.value BETWEEN 23 AND 27 ORDER BY o.id`);
  db.exec(`CREATE TABLE numbers(owner TEXT,field TEXT,pos INTEGER,n REAL NOT NULL,PRIMARY KEY(owner,field,pos)) WITHOUT ROWID;
    CREATE INDEX number_range ON numbers(field,n,owner);
    INSERT INTO numbers SELECT o.id,'age',j.key,j.value FROM objects o,json_each(o.fields,'$.age') j;`);
  const projectionBytes = bytes()-baseBytes;
  const projection = compare(`SELECT DISTINCT o.id FROM numbers n JOIN objects o ON o.id=n.owner
    WHERE n.field='age' AND n.n BETWEEN 23 AND 27 AND o.world='A'
    AND EXISTS (SELECT 1 FROM refs r WHERE r.owner=n.owner AND r.field='group' AND r.target='g2') ORDER BY o.id`);
  const before = bytes();
  db.exec(`
    CREATE TABLE owners(id TEXT PRIMARY KEY,world TEXT NOT NULL);
    CREATE INDEX owner_world ON owners(world,id);
    INSERT INTO owners SELECT id,world FROM objects;
    CREATE TABLE fields(owner TEXT REFERENCES owners(id),field TEXT,PRIMARY KEY(owner,field)) WITHOUT ROWID;
    CREATE TABLE vals(owner TEXT,field TEXT,pos INTEGER,n REAL,ref TEXT,file TEXT,version INTEGER,payload TEXT,
      PRIMARY KEY(owner,field,pos), FOREIGN KEY(owner,field) REFERENCES fields(owner,field),
      CHECK ((n IS NOT NULL)+(ref IS NOT NULL)+(file IS NOT NULL)+(payload IS NOT NULL)=1),
      CHECK ((file IS NULL)=(version IS NULL))) WITHOUT ROWID;
    CREATE INDEX by_number ON vals(field,n,owner) WHERE n IS NOT NULL;
    CREATE INDEX by_ref ON vals(ref,field,owner) WHERE ref IS NOT NULL;
  `);
  const field = db.prepare('INSERT INTO fields VALUES (?,?)');
  const value = db.prepare('INSERT INTO vals VALUES (?,?,?,?,?,?,?,?)');
  db.transaction(()=>{
    for (const o of entries) for (const [key,list] of Object.entries(o.fields)) {
      field.run(o.id,key);
      list.forEach((item,pos)=>{
        const v = item as {ref:string;resource:string;version:number};
        const cells = key==='age' ? [item,null,null,null,null] :
          ['source','target','group'].includes(key) ? [null,v.ref,null,null,null] :
          key==='body' ? [null,null,v.resource,v.version,null] : [null,null,null,null,JSON.stringify(item)];
        value.run(o.id,key,pos,...cells);
      });
    }
  })();
  const splitBytes = bytes()-before;
  const read = db.prepare(`SELECT f.field,v.pos,v.n,v.ref,v.file,v.version,v.payload
    FROM fields f LEFT JOIN vals v USING(owner,field) WHERE f.owner=? ORDER BY f.field,v.pos`);
  function restore(id:string) {
    const out: ContentObject['fields'] = {};
    for (const row of read.all(id) as {field:string;pos:number|null;n:number|null;ref:string|null;file:string|null;version:number|null;payload:string|null}[]) {
      const values = out[row.field] ??= [];
      if (row.pos!==null) values.push(row.payload!==null ? JSON.parse(row.payload) :
        row.ref!==null ? {ref:row.ref} : row.file!==null ? {resource:row.file,version:row.version} : row.n);
    }
    return out;
  }
  for (const o of entries) assert.deepEqual(restore(o.id),o.fields);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
  const split = compare(`SELECT DISTINCT o.id FROM vals n JOIN owners o ON o.id=n.owner
    WHERE n.field='age' AND n.n BETWEEN 23 AND 27 AND o.world='A'
    AND EXISTS (SELECT 1 FROM vals r WHERE r.owner=n.owner AND r.field='group' AND r.ref='g2') ORDER BY o.id`);
  const detail = db.prepare('SELECT fields FROM objects WHERE id=?').pluck();
  const readJson = time(()=>JSON.parse(detail.get('2') as string));
  const readSplit = time(()=>restore('2'));
  const setAge = db.prepare("UPDATE objects SET fields=json_set(fields,'$.age[0]',?) WHERE id='2'");
  const setNumber = db.prepare("UPDATE numbers SET n=? WHERE owner='2' AND field='age' AND pos=0");
  const setSplit = db.prepare("UPDATE vals SET n=? WHERE owner='2' AND field='age' AND pos=0");
  let next = 0;
  const writeJson = time(()=>setAge.run(++next));
  const writeProjection = time(db.transaction(()=>{setAge.run(++next);setNumber.run(next);}));
  const writeSplit = time(()=>setSplit.run(++next));
  // Exercise a bulk type conversion and rollback, including the derived numeric index.
  function convert(sql:string) {
    const start = performance.now();
    db.exec('BEGIN');
    try { db.exec(sql); }
    finally { db.exec('ROLLBACK'); }
    return +(performance.now()-start).toFixed(3);
  }
  const jsonConversion = convert(`UPDATE objects SET fields=json_set(fields,'$.age[0]',CAST(json_extract(fields,'$.age[0]') AS TEXT))
    WHERE json_type(fields,'$.age[0]')='integer'; DELETE FROM numbers WHERE field='age'`);
  const splitConversion = convert(`UPDATE vals SET payload=json_quote(CAST(CAST(n AS INTEGER) AS TEXT)),n=NULL WHERE field='age'`);
  assert.deepEqual(restore('1'),entries[1]!.fields);
  assert.deepEqual(JSON.parse(detail.get('1') as string),entries[1]!.fields);
  assert.equal(db.prepare('SELECT count(*) FROM numbers').pluck().get(),10_000);
  console.log(JSON.stringify({objects:entries.length,matches:expected.length,baseBytes,projectionBytes,splitBytes,
    raw,projection,split,readJson,readSplit,writeJson,writeProjection,writeSplit,jsonConversion,splitConversion}));
} finally { db.close(); }
