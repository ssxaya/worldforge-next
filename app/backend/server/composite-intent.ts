import { reviseText } from '../../contracts/wiki-revision.ts';
import { bodyRefs, isFolder, titleOf } from '../../client/wiki.ts';
import type { WorkspaceState } from '../../contracts/workspace.ts';
import type { WikiEditProposal, WorldAgentRequest } from '../../contracts/world-agent.ts';

const escape = (s:string) => s.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
const literal = (s:string) => '(?:' + [s,'《'+s+'》','“'+s+'”','「'+s+'」'].map(escape).join('|') + ')';
const safe = (s:string) => !!s.trim() && !/[，,。；;！?？\r\n《》“”]/u.test(s);
const set = '(?:改成|改为|修改成|修改为|设为|设置为|更新为|调整为|换成|替换为)';
const verb = '(?:把|将|给|为)?';
const digits = ['零','一','二','三','四','五','六','七','八','九','十'];

// Compare a multi-clause instruction with the complete set of proposed effects.
// Every clause and every operation must be accounted for exactly once.
export function matchesComposite(command:string, edit:WikiEditProposal, state:WorkspaceState,
  request:WorldAgentRequest, readBody?:(world:string,id:string,version:number)=>string) {
  if (edit.basis !== 'user' || edit.revision !== state.revision || !safe(edit.title)) return false;
  const {worldId,objects} = request;
  if (edit.input.action==='space') {
    const {op,path,text,targetId}=edit.input;
    if (objects.length || path && !safe(path)) return false;
    const file=state.resources.find(r=>r.id===targetId&&r.worldId===worldId&&r.space);
    if(op==='save')return !!path && !!text && command==='将以下原文保存到'+path+'：'+text;
    if(!file || !safe(file.path) || state.resources.filter(r=>r.worldId===worldId&&r.path===file.path).length!==1)return false;
    if(op==='archive'||op==='delete')return command===(op==='archive'?'归档':'删除')+'空间文件'+file.path;
    return (op==='move'||op==='copy')&&command==='把空间文件'+file.path+(op==='move'?'移动到':'复制到')+path;
  }
  if (edit.input.action==='batch') {
    const {fill,definition,edits,identities}=edit.input;
    if (edit.input.template || !fill || definition || edits.length || identities.length || objects.length ||
        ![fill.prefix,fill.source,fill.field].every(safe)) return false;
    return new RegExp('^把名称以'+literal(fill.prefix)+'开头的条目的'+literal(fill.source)+
      '中的固定数字填入空的'+literal(fill.field)+'字段[。！!]?$','u').test(command);
  }
  if (edit.input.action==='identity') {
    const {op,targetId,redirects,otherId}=edit.input;
    const row=state.objects.find(o=>o.id===targetId && o.worldId===worldId);
    if (!row || titleOf(state,row)!==edit.title || redirects.length || otherId || /保留原文|未核对/u.test(edit.items[0]?.after??'')) return false;
    const explicit=objects.length===1 && objects[0]?.id===targetId;
    if (!explicit && (objects.length || state.objects.filter(o=>o.worldId===worldId && titleOf(state,o)===edit.title).length!==1)) return false;
    const label=literal(edit.title);
    const verb=op==='unlink'?'(?:解除|删除)':op==='delete'?'删除':op==='reverse'?'反转':null;
    if (!verb) return false;
    const kind=op==='delete'?(isFolder(state,row)?'目录':'条目'):'关系';
    return new RegExp('^(?:仅|只)?'+verb+'(?:这条)?(?:'+kind+label+'|'+label+kind+(explicit?'|这条'+kind+'|当前'+kind:'')+')[。！!]?$','u').test(command);
  }
  const {targetId,action,fields,locations,bodies,title,aliasField} = edit.input;
  const rows = state.objects.filter(row => row.worldId === worldId);
  const named = (name:string) => rows.filter(row => titleOf(state,row).trim().toLowerCase() === name.toLowerCase());
  const row = rows.find(o => o.id === targetId);
  const explicit = objects.length === 1 && objects[0]?.id === targetId;
  if (targetId && (!row || titleOf(state,row) !== edit.title || (!explicit && (objects.length || named(edit.title).length !== 1)))) return false;
  if (title && (!safe(title) || named(title).some(o=>o.id !== targetId))) return false;
  if (!targetId && objects.length) return false;
  const clauses = command.replace(/[。！!]$/u,'').split(/[，,；;]/u).map(s=>s.trim());
  const name = literal(edit.title);
  const subject = explicit ? '(?:'+name+'|她|他|该条目|当前条目)?' : name;
  if (action === 'edit') {
    const first = clauses[0]!;
    const match = first.match(new RegExp('^'+verb+subject+'(?:的)?'));
    if (!match || !/(改|设置|设为|清空|移除|增加|添加|放入|另放|移动|删除|删掉|更新|调整|替换|换成)/.test(command)) return false;
    clauses[0] = first.slice(match[0].length).trim();
  }
  const consume = (...patterns:string[]) => {
    const index = clauses.findIndex(c=>patterns.some(pattern=>new RegExp('^(?:'+pattern+')$','u').test(c)));
    if (index < 0) return false;
    clauses.splice(index,1);
    return true;
  };
  if (action !== 'edit') {
    if (!title) return false;
    const kind = action === 'folder' ? '(?:文件夹|目录)' : '条目';
    if (action === 'copy' ? !consume('复制'+name+'(?:为|成)'+literal(title)) :
        !consume('(?:新建|创建|新增)(?:一个)?(?:'+kind+literal(title)+'|'+literal(title)+kind+')')) return false;
  } else if (title && !consume('(?:改名|重命名|更名)(?:为|成)?'+literal(title),'名称'+set+literal(title))) return false;
  const definition = (key:string) => state.definitions.find(d=>!d.system && (d.scope === worldId || d.scope === 'global') && (d.id===key || d.name===key));
  if (aliasField) {
    const alias = definition(aliasField);
    if (!title || !alias || !safe(alias.name) || !consume('(?:旧名|原名)(?:留作|作为|保留为|加入)'+literal(alias.name),
      '(?:把|将)?(?:原名|旧名)(?:保留为|留作|加入)'+literal(alias.name))) return false;
  }
  for (const field of fields) {
    const d = definition(field.name);
    if (!d || !safe(d.name)) return false;
    const key = literal(d.name);
    if (field.op === 'unset' || field.op === 'clear') {
      if (!consume((field.op === 'unset' ? '(?:删除|移除)' : '清空')+key+'(?:字段)?')) return false;
      continue;
    }
    if (!field.values.length || field.values.some(v=>!safe(v))) return false;
    const values = field.values.map(v => d.type === 'boolean' && v === 'false' ? '(?:否|false)' :
      d.type === 'boolean' && v === 'true' ? '(?:是|true)' : literal(v)).join('、');
    const operator = field.op === 'set' ? '(?:'+set+'|为|是|[:：]|\\s+)' :
      field.op === 'add' ? '(?:添加|增加|新增)' : '(?:移除|删除|删掉)';
    if (!consume(verb+'(?:改|修改|设置|更新)?'+key+'\\s*'+operator+'\\s*'+values)) return false;
  }
  for (const location of locations) {
    if (location.op === 'clear') {
      if (!consume('(?:移至|移入|转到)待整理')) return false;
      continue;
    }
    const folder = rows.find(o=>o.id===location.id && isFolder(state,o));
    if (!folder) return false;
    const label = titleOf(state,folder);
    if (!safe(label) || named(label).length !== 1) return false;
    const dest = literal(label)+'(?:目录|文件夹)?';
    if (location.op === 'remove' ? !consume('(?:移出'+dest+'|从'+dest+'移除)') :
        !consume((location.op === 'move' ? '(?:移到|移至|移入|移动到)' : '(?:另放|另放到|同时放入|添加到|加入)')+dest)) return false;
  }
  for (const change of bodies) {
    const {original,replacement,start,resourceId,version} = change;
    if (!row || !readBody || change.detach || !safe(original) || replacement && !safe(replacement) || bodyRefs(state,row).length !== 1) return false;
    const text = readBody(worldId,resourceId,version);
    if (!text.startsWith(original,start)) return false;
    try {
      reviseText(text,[{...change,id:'edit',reason:'',basis:'user',evidence:[]}]);
    } catch { return false; }
    const ordinal = text.slice(0,start).split(original).length;
    const position = '第(?:'+ordinal+'|'+(digits[ordinal] ?? ordinal)+')(?:个|处|次)';
    const place = text.indexOf(original) === text.lastIndexOf(original) ? '(?:'+position+')?' : position;
    const source = '(?:正文|原文)(?:中|里)?(?:的)?'+place+'\\s*'+literal(original);
    if (replacement ? !consume(verb+source+'\\s*'+set+'\\s*'+literal(replacement)) :
        !consume('(?:删除|删掉)'+source)) return false;
  }
  return !clauses.length;
}
