import { matchesComposite } from './composite-intent.ts';
import {objectVersion} from '../core/model.ts';
import { bodyRefs, kindOf, resourceText, titleOf, valuesFor } from '../../client/wiki.ts';
import type { AgentTask } from '../../contracts/collaboration.ts';
import type { WorkspaceState } from '../../contracts/workspace.ts';
import type { WikiRevision } from '../../contracts/world-agent.ts';

type Decision = { kind: 'read' | 'preview' | 'execute'; reason: string };
type ReadBody = (worldId: string, resourceId: string, version: number) => string;
const preview = (reason: string): Decision => ({ kind: 'preview', reason });
const execute = (reason: string): Decision => ({ kind: 'execute', reason });

// Compare the complete imperative against the proposed effect. Neither a model
// intent label nor the presence of a verb in a quote is a mandate to commit.
function literal(value: string) {
  const escaped = value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  return '(?:' + escaped + '|《' + escaped + '》|“' + escaped + '”|「' + escaped + '」|"' + escaped + '")';
}
const setVerb = '(?:改|修改|更改|更新|设置|设|调整|换|替换)(?:成|为)';
const bodyName = '(?:的)?(?:正文|原文)(?:中|里)?(?:的)?';
function matches(command: string, ...parts: string[]) {
  // Several adjacent components may be optional. Bound inter-token space so
  // pathological whitespace cannot cause combinatorial backtracking.
  return new RegExp('^' + parts.join('\\s?') + '[。.!！]?$','u').test(command);
}

function localEdit(command: string, target: string, p: WikiRevision, text: string) {
  const [edit] = p.changes;
  if (!edit || p.changes.length !== 1 || edit.basis !== 'user') return false;
  const {original, replacement, start, end} = edit;
  if (text.slice(start, end) !== original || original === replacement) return false;
  if (!original) {
    const prefix = new RegExp('^(?:在|给|为)?' + target + bodyName + '(.+?)(前|后)(?:面)?(?:插入|添加|加上)[:：]?' + literal(replacement) + '[。.!！]?$','u');
    const match = command.match(prefix);
    if (!match) return false;
    const anchor = match[1]!.replace(/^(?:“(.+)”|「(.+)」|"(.+)")$/u, '$1$2$3');
    const at = text.indexOf(anchor);
    return at >= 0 && at === text.lastIndexOf(anchor) && at + (match[2] === '后' ? anchor.length : 0) === start;
  }
  // The model supplies context to locate a change. Only the author can choose
  // which occurrence to change if the original is repeated.
  if (text.indexOf(original) !== start || text.lastIndexOf(original) !== start) return false;
  const from = literal(original);
  return replacement
    ? matches(command, '(?:把|将)?', target, bodyName, from, setVerb, literal(replacement))
    : matches(command, '(?:删除|删掉|移除)', target, bodyName, from) ||
      matches(command, '(?:把|将)', target, bodyName, from, '(?:删除|删掉|移除)');
}

export function delegationDecision(task: AgentTask, state: WorkspaceState, readBody?: ReadBody): Decision {
  const work = task.worldAgent;
  const read: Decision = {kind:'read', reason:'本轮只查阅，不执行修改。'};
  if (work?.executor !== 'agents-sdk-v1') return read;
  const {worldId, prompt, searchOnly, delivery, objects} = work.request;
  if (searchOnly || delivery === 'read') return read;
  if (delivery !== 'delegate') return preview('仅提供建议，等待你决定。');

  const command = prompt.trim().replace(/^(?:请|麻烦)?(?:你)?(?:帮我|替我)?(?:直接)?(?:只)?\s*/u, '');
  if (/[?？]|(?:吗|么|呢|好不好|行不行|对不对|有何影响|怎么样|如何|什么意思)[。！!]?$/u.test(command) ||
      /^(?:检查|核查|查一下|查找|查询|搜索|确认一下|核实|只读|分析|解释|看看|告诉我)/u.test(command) ||
      /(?:别|不要|不用|无需|禁止|不得|不能|暂不|不许|不必)(?:再|先|直接|自动|实际)?(?:动|改|写|删|执行|保存|提交|应用|创建|新建|新增|更新|添加|把|将)/u.test(command))
    return read;
  if (/假如|假设|如果|要是|先看|先给|先提|先试|等我|确认后|预览|候选|草稿|建议|方案|设想|是否|能否|据说|说过|转述|[。！？!?]\s*[^”」"]/u.test(command))
    return preview('先看方案，不自动写入。');

  const candidates = [work.reply?.edit,work.reply?.wiki,work.reply?.wikiRevision].filter(Boolean);
  if (candidates.length!==1 || candidates[0]!.revision!==state.revision ||
      objects.some(ref=>!state.objects.some(row=>row.id===ref.id && row.worldId===worldId && objectVersion(row)===ref.version)))
    return preview('请先核对候选和当前版本。');
  if (work.reply?.edit) {
    return matchesComposite(command,work.reply.edit,state,work.request,readBody)
      ? execute('已核实本轮指定的条目与各项修改。') : preview('请核对组合修改的范围与依据，尚未写入。');
  }
  const wiki = work.reply?.wiki, revision = work.reply?.wikiRevision;
  const p = wiki ?? revision;
  if (!p || (revision && revision.worldId !== worldId))
    return preview('请先核对候选和当前版本。');
  const uncertain = preview('修改范围或依据还需确认，仅保留建议。');
  // Delimiters inside a name can consume the next clause or change the object
  // nominated by a quoted title. Leave these requests for explicit review.
  const labels = [p.title, ...(wiki?.fields.map(f => f.name) ?? []),
    ...(wiki?.relation ? [wiki.relation.name, wiki.relation.otherTitle] : [])];
  if (labels.some(label => !label.trim() || /[《》“”「」"，,。；;：:\r\n]/u.test(label))) return uncertain;
  const local = state.objects.filter(o => o.worldId === worldId);
  const named = (title: string) => local.filter(o => titleOf(state, o).trim().toLowerCase() === title.trim().toLowerCase());
  const linked = (id: string) => objects.some(o => o.id === id);
  const unique = (id: string, title: string) => {
    const same = named(title);
    return same.some(o => o.id === id && kindOf(o) === 'entry' && titleOf(state, o) === title) &&
      (same.length === 1 || same.filter(o => linked(o.id)).length === 1 && linked(id));
  };
  if (p.targetId ? !unique(p.targetId, p.title) || objects.length && !linked(p.targetId)
      : named(p.title).length || objects.length)
    return preview('无法唯一确认委托对象，请核对条目引用。');

  const name = literal(p.title);
  const target = objects.length === 1 && objects[0]!.id === p.targetId
    ? '(?:' + name + '|当前条目|该条目|这个条目|她|他|它)?' : name;
  const body = readBody ?? ((_, id, version) => resourceText(state, id, version));
  if (revision) {
    const text = body(worldId, revision.resourceId, revision.version);
    return localEdit(command, target, revision, text) ? execute('按本轮指定的原文位置修订正文。') : uncertain;
  }
  if (!wiki) return uncertain;
  const {fields, append, relation, basis, targetId} = wiki;
  if (!targetId) {
    if (fields.length || relation || basis !== 'user') return uncertain;
    const create = '(?:新建|建立|创建|新增|添加)(?:一个|一条)?(?:名为|叫做|叫)?(?:Wiki\\s*)?';
    const title = '(?:条目' + name + '|' + name + '(?:的)?条目)';
    return matches(command, create, title, append ? '[，,]?(?:正文|内容)(?:为|是|[:：])' + literal(append) : '')
      ? execute('按本轮指定的名称和内容建立条目。') : uncertain;
  }
  if (Number(!!fields.length) + Number(!!append) + Number(!!relation) !== 1) return uncertain;
  if (append) {
    const row = local.find(o => o.id === targetId)!;
    const ref = bodyRefs(state, row)[0];
    if (ref && body(worldId, ref.resource, ref.version).trimEnd().endsWith(append))
      return preview('正文末尾已有相同内容，未重复追加。');
    if (basis === 'user' && (matches(command, '(?:给|为|在|向)?', target, '(?:的)?(?:正文|原文)?(?:中|里|末尾)?', '(?:追加|添加|补上|加上)(?:正文|一段|一句)?[:：]?', literal(append)) ||
        matches(command, '(?:追加|补上)', target, '(?:的)?正文[:：]?', literal(append))))
      return execute('追加本轮指定的原文。');
    if (basis === 'creation' && (task.policy?.contribution === 'expand' || task.policy?.contribution === 'create') &&
        (matches(command, '(?:补完|补写|续写|完善|扩写)(?:并|并且)(?:写入|保存|提交)', target, '(?:的)?(?:正文|故事|生平|经历)?') ||
         matches(command, '(?:补完|补写|续写|完善|扩写)', target, '(?:的)?(?:正文|故事|生平|经历)?', '(?:并|并且)(?:写入|保存|提交)')))
      return execute('按委托补写正文，新增部分属于创作。');
    return uncertain;
  }
  if (basis !== 'user') return uncertain;
  if (relation) {
    if (!unique(relation.otherId, relation.otherTitle) || targetId === relation.otherId) return uncertain;
    const [from, to] = relation.direction === 'out' ? [targetId, relation.otherId] : [relation.otherId, targetId];
    const source = relation.direction === 'out' ? target : literal(relation.otherTitle);
    const dest = relation.direction === 'out' ? literal(relation.otherTitle) : target;
    const link = literal(relation.name);
    const action = '(?:建立|添加|创建|新增|新建)(?:一条|一个)?';
    if (!(matches(command, '(?:给|为)', source, action, '(?:指向|到)', dest, '(?:的)?', link, '关系') ||
          matches(command, action, '(?:从)?', source, '(?:指向|到|→|->)', dest, '(?:的)?', link, '关系'))) return uncertain;
    const endpoint = (v: unknown, id: string) => v && typeof v === 'object' && 'ref' in v && v.ref === id;
    if (named(relation.name).some(o => kindOf(o) === 'relation' && valuesFor(state,o,'source').some(v => endpoint(v,from)) &&
        valuesFor(state,o,'target').some(v => endpoint(v,to)))) return preview('请核对是否已有相同关系。');
    return execute('按本轮指定的两个端点和方向建立关系。');
  }
  const [field] = fields;
  if (!field || fields.length !== 1 || !state.definitions.some(d => d.id === field.id && d.name === field.name &&
      !d.system && d.type === 'text' && (d.scope === worldId || d.scope === 'global'))) return uncertain;
  const key = literal(field.name), value = literal(field.value);
  if (/[，,；;\r\n]/u.test(field.value)) return uncertain;
  return matches(command, '(?:把|将)?', target, '(?:的)?', key, '(?:字段)?', setVerb, value) ||
         matches(command, '(?:修改|更新|设置|更改)', target, '(?:的)?', key, '(?:字段)?', '(?:为|成|[:：])', value)
    ? execute('按本轮指定的字段和值修改。') : uncertain;
}
