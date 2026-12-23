/** Inspect an offline copy. Never instantiate the application or run migrations on the input. */
import Database from 'better-sqlite3';
import { pathToFileURL } from 'node:url';
import { validateState, type WorkspaceState } from '../backend/core/model.ts';
import { AppError } from '../backend/core/errors.ts';
import { WorkspaceRepository } from '../backend/server/workspace.ts';
import { WORKSPACE_DB_VERSION } from '../backend/server/storage-version.ts';

type Issue = { table:string; id:string; problem:string; impact:string };
type Row = { id:string; data:string };

export function auditCopy(filename:string) {
  const db = new Database(filename,{readonly:true,fileMustExist:true});
  try {
    db.pragma('query_only = ON');
    return db.transaction(()=>inspect(db))();
  } finally { db.close(); }
}

function inspect(db:Database.Database) {
  const issues:Issue[]=[];
  const report=(table:string,id:string,problem:string,impact='主数据或归属不可靠，暂停迁移')=>
    issues.push({table,id,problem,impact});
  const version=Number(db.pragma('user_version',{simple:true}));
  if(version<4 || version>WORKSPACE_DB_VERSION) throw Error('Unsupported copy version');
  if(db.pragma('integrity_check',{simple:true})!=='ok') report('SQLite','-','文件或索引完整性检查失败');
  for(const row of db.pragma('foreign_key_check') as {table:string;rowid:number}[])
    report(row.table,String(row.rowid),'外键不匹配，编号为 rowid');
  const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[];
  for(const table of tables){
    if(!/^(core|agent|space|demo|app)_[a-z_]+$/.test(table)) continue;
    const keys=db.pragma('table_info('+table+')') as {name:string;pk:number}[];
    const clauses=keys.filter(k=>k.pk).map(k=>'"'+k.name.replaceAll('"','""')+'" IS NULL');
    if(clauses.length && db.prepare('SELECT 1 FROM '+table+' WHERE '+clauses.join(' OR ')+' LIMIT 1').get())
      report(table,'-','存在空主键');
  }
  const load=<T extends {id:string}>(table:string):T[]=>{
    const rows:T[]=[];
    for(const {id,data} of db.prepare('SELECT id,data FROM '+table+' ORDER BY id').iterate() as Iterable<Row>){
      try {
        const row:T=JSON.parse(data);
        if(!id || row.id!==id) report(table,id,'主键和内容身份不一致');
        else rows.push(row);
      }catch{report(table,id,'内容格式异常');}
    }
    return rows;
  };
  for(const table of ['core_history','core_resource_versions']){
    const key=table==='core_history'?'revision':'id';
    const bad=db.prepare('SELECT '+key+' FROM '+table+' WHERE NOT json_valid(data)').pluck().all();
    for(const id of bad) report(table,String(id),'内容格式异常');
  }
  const wrongHistory=db.prepare(`SELECT revision FROM core_history WHERE json_valid(data) AND
    (operationId IS NOT json_extract(data,'$.operationId') OR revision IS NOT json_extract(data,'$.revision'))`).pluck().all();
  for(const rev of wrongHistory) report('core_history',String(rev),'修订号或操作编号不符');
  const versions=db.prepare(`SELECT id,version,json_extract(data,'$.id') AS storedId,
    json_extract(data,'$.version') AS storedVersion,json_extract(data,'$.mime') AS mime,
    json_extract(data,'$.hash') AS hash FROM core_resource_versions WHERE json_valid(data)`).all() as
    {id:string;version:number;storedId:string;storedVersion:number;mime:string;hash:string}[];
  for(const v of versions) if(v.id!==v.storedId || v.version!==v.storedVersion)
    report('core_resource_versions',v.id,'资源版本身份不一致');
  const state:WorkspaceState={
    revision:db.prepare('SELECT revision FROM core_meta WHERE id=1').pluck().get() as number,
    worlds:load('core_worlds'),definitions:load('core_definitions'),objects:load('core_objects'),resources:load('core_resources'),
    resourceVersions:versions.map(v=>({...v,content:''})),
  };
  const worlds=new Set(state.worlds.map(w=>w.id));
  if(state.revision!==db.prepare('SELECT COALESCE(max(revision),0) FROM core_history').pluck().get())
    report('core_meta','1','修订号与最新历史不一致');
  const owners=new Map((db.prepare('SELECT id,collection FROM core_identities').all() as {id:string;collection:string}[]).map(r=>[r.id,r.collection]));
  for(const collection of ['objects','resources','definitions'] as const) for(const row of state[collection]){
    if(owners.get(row.id)!==collection) report('core_'+collection,row.id,'当前记录与身份登记不符');
    if('worldId' in row && !worlds.has(row.worldId)) report('core_'+collection,row.id,'所属世界不存在');
  }
  const resourceOwners=new Map((db.prepare('SELECT id,worldId FROM core_resource_owners').all() as
    {id:string;worldId:string}[]).map(row=>[row.id,row.worldId]));
  for(const resource of state.resources) if(resourceOwners.get(resource.id)!==resource.worldId)
    report('core_resource_owners',resource.id,'当前资源与历史归属登记不一致','旧版本的读取范围可能有误');
  // Rebuild only disposable indexes in an independent memory database. Historical
  // identities and retired resource versions intentionally outlive current rows.
  const scratch=new Database(':memory:');
  try {
    const {queries}=new WorkspaceRepository(scratch);
    const refs=validateState(state);
    scratch.transaction(()=>{
      queries.syncDirectory(state.objects,state.definitions);
      const put=scratch.prepare('INSERT OR IGNORE INTO core_references VALUES(?,?,?,?)');
      for(const ref of refs) put.run(ref.ownerId,ref.fieldId,ref.targetId,ref.kind);
      const meta=scratch.prepare('INSERT INTO core_version_info VALUES(?,?,?,?)');
      for(const v of versions) meta.run(v.id,v.version,v.mime,v.hash);
    })();
    for(const [table,identity] of [['core_directory','id'],['core_field_search','objectId'],
      ['core_references','ownerId'],['core_version_info','id']] as const){
      const query='SELECT * FROM '+table;
      const expected=new Map<string,string>();
      for(const row of scratch.prepare(query).iterate() as Iterable<Record<string,string>>)
        expected.set(JSON.stringify(row),row[identity]!);
      for(const row of db.prepare(query).iterate() as Iterable<Record<string,string>>)
        if(!expected.delete(JSON.stringify(row))) report(table,row[identity]!,'索引多出记录或内容不符','读取结果可能与原始资料不同');
      for(const id of expected.values()) report(table,id,'缺少索引记录','读取时可能漏掉资料');
    }
  }catch(error){
    const path=error instanceof AppError ? (error.details as {path?:string}|undefined)?.path : undefined;
    const [kind,id]=path?.split('.')??[];
    const reason=error instanceof AppError && error.code==='MODEL_INVALID' ? error.message : '业务校验或索引重建失败';
    report(kind?'core_'+kind:'workspace',id??'-',reason,'后续索引对账未完成，先核实主数据再复查');
  }finally{scratch.close();}
  if(tables.includes('agent_tasks') && tables.includes('agent_sessions')){
    const sessions=new Set(load('agent_sessions').map(s=>s.id));
    for(const task of load<{id:string;sessionId:string}>('agent_tasks'))
      if(!sessions.has(task.sessionId)) report('agent_tasks',task.id,'所属会话不存在');
    for(const [table,field] of [['agent_reading_notes','taskId'],['agent_proposal_parts','task']] as const){
      if(!tables.includes(table)) continue;
      const missing=db.prepare(`SELECT DISTINCT p.${field} FROM ${table} p
        LEFT JOIN agent_tasks t ON t.id=p.${field} WHERE t.id IS NULL`).pluck().all();
      for(const key of missing) report(table,String(key),'所属任务不存在','断点或候选无法通过原任务恢复');
    }
  }
  return {version,issues};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(process.argv.length!==3) throw Error();
    const result=auditCopy(process.argv[2]!);
    console.log(JSON.stringify(result,null,2));
    if(result.issues.length) process.exitCode=1;
  }catch{console.error('无法完成体检。请指定一份已关闭且版本受支持的 SQLite 副本。');process.exitCode=2;}
}
