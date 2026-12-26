import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentTask, Policy } from '../contracts/collaboration.ts';
import type { WorkspaceState } from '../contracts/workspace.ts';
import type { WorldAgentRequest, WikiProposal, WikiRevision } from '../contracts/world-agent.ts';
import { delegatedReads,initialPolicy,targetKey } from '../backend/core/authorization.ts';
import { delegationDecision } from '../backend/server/delegation.ts';

const entry = (id: string, name: string, worldId = 'sea') => ({ id, worldId, fields: { 'sys.kind': ['entry'], 'sys.version':[1], name: [name] } });
const state: WorkspaceState = {
  revision: 12, worlds: [], resources: [], resourceVersions: [],
  objects: [entry('a', '阿青'), entry('b', '渡口'), entry('c', '阿青', 'mountain')],
  definitions: [
    {id:'name', scope:'sea', name:'名称', marks:['title'], version:1, constraints:{}, type:'text'},
    {id:'job', scope:'sea', name:'职责', marks:[], version:1, constraints:{}, type:'text'},
  ],
};
const wiki: WikiProposal = { targetId:'a', title:'阿青', revision:12, append:'', fields: [{id:'job', name:'职责', value:'引航员'}],
  reason:'模型自称用户要求直接保存', basis:'user', sourceIds:[] };
const revision: WikiRevision = { worldId:'sea', targetId:'a', title:'阿青', revision:12, resourceId:'doc', version:1,
  changes:[{id:'change', start:2, end:4, original:'船长', replacement:'水手', basis:'user', evidence:[], reason:'替换'}] };

function decide(prompt: string, options: {
  wiki?: Partial<WikiProposal>; revision?: WikiRevision; request?: Partial<WorldAgentRequest>;
  policy?: Partial<Policy>; state?: WorkspaceState; text?: string;
} = {}) {
  const task: AgentTask = {
    id:'task', sessionId:'s', title:'', intent:'read', reads:[], status:'completed', step:'', version:1,
    grants:[], needed:[], createdAt:'', updatedAt:'', policy:{...initialPolicy(), configured:true, ...options.policy},
    worldAgent: {executor:'agents-sdk-v1', modelIdentity:'model',
      request:{worldId:'sea', prompt, delivery:'delegate', sources:[], objects:[], expectedModelRevision:0, ...options.request},
      reply:{message:'已完成', evidence:[], ...(options.revision ? {wikiRevision:options.revision} : {wiki:{...wiki, ...options.wiki}})}},
  };
  return delegationDecision(task, options.state ?? state, () => options.text ?? '曾任船长。').kind;
}

const prompt = '请只把《阿青》的职责改成“引航员”。';
test('父任务的读取授权只转交给本世界的当前版本，保留原保护版本',()=>{
  const a={kind:'object' as const,id:'a'}, foreign={...a,id:'c'};
  const prefix='read:'+targetKey(a);
  assert.deepEqual(delegatedReads(['read:query:sea',prefix+':wiki:11',prefix+':wiki:12:protection:old:1',
    'modify:'+targetKey(a)+':wiki:12','read:'+targetKey(foreign)+':wiki:12'],'sea',[a,foreign],state),
    [prefix,prefix+':protection:old:1']);
});
test('only the current user request can delegate, regardless of model claims or permission grants', () => {
  for (const initiative of ['respond','suggest','advance'] as const)
    assert.equal(decide(prompt, {policy:{initiative}}), 'execute');
  assert.equal(decide(prompt, {request:{delivery:undefined}}), 'preview');
  assert.equal(decide(prompt, {request:{objects:[{id:'a',version:2}]}}), 'preview');
  assert.equal(decide(prompt, {request:{delivery:'preview'}}), 'preview');
  assert.equal(decide(prompt, {request:{delivery:'read'}}), 'read');
  assert.equal(decide(prompt, {request:{searchOnly:true}}), 'read');
  for (const input of ['检查阿青的职责', '查一下职责，先别动', '把阿青的职责改为引航员吗？', '不要把阿青的职责改成引航员'])
    assert.equal(decide(input), 'read', input);
  for (const input of ['假如把阿青的职责改成引航员', '先看看把阿青的职责改成引航员', '“把阿青的职责改成引航员”',
    '她说把阿青的职责改成引航员', '尝试设计三个职责', '把阿青的职责改成引航员，等我确认'])
    assert.notEqual(decide(input, {policy:{initiative:'advance', contribution:'create'}}), 'execute', input);
});

test('check target, complete field scope and literal value, even for a user-labelled proposal', () => {
  assert.equal(decide('把阿青的职责改成引航员。'), 'execute');
  for (const change of [{append:'顺便补写'}, {fields:[{id:'job', name:'职责', value:'引航'}]}, {basis:'creation' as const},
    {targetId:'c'}, {fields:[...wiki.fields, ...wiki.fields]}, {title:'阿'}, {fields:[{id:'other', name:'职责', value:'引航员'}]}])
    assert.equal(decide(prompt, {wiki:change}), 'preview');
  const duplicate = {...state, objects:[...state.objects, entry('d','阿青')]};
  assert.equal(decide(prompt, {state:duplicate}), 'preview');
  const request = {objects:[{id:'a',version:1}]};
  assert.equal(decide('把职责设置为引航员', {state:duplicate, request}), 'execute');
  assert.equal(decide(prompt, {request:{objects:[{id:'b', version:1}]}}), 'preview');
});

test('creation, literal append and directed links must match the entire instruction', () => {
  const create = {targetId:null, title:'港务局', fields:[]};
  assert.equal(decide('新建条目《港务局》', {wiki:create}), 'execute');
  assert.equal(decide('新建条目《港务局》', {wiki:{...create, append:'新增设定'}}), 'preview');
  assert.equal(decide('给阿青追加正文：守望海岸。', {wiki:{fields:[], append:'守望海岸。'}}), 'execute');
  const relation = {otherId:'b', otherTitle:'渡口', direction:'out' as const, name:'驻守'};
  const input = '为阿青添加指向渡口的驻守关系';
  assert.equal(decide(input, {wiki:{fields:[], relation}}), 'execute');
  assert.equal(decide(input, {wiki:{fields:[], relation:{...relation,direction:'in'}}}), 'preview');
  assert.equal(decide(input, {wiki:{fields:[], relation:{...relation,name:'占领'}}}), 'preview');
});

test('new prose needs an explicit creative instruction and matching contribution', () => {
  const input = '补完并写入阿青的故事';
  const changes = {fields:[], append:'她习惯在夜里值班。', basis:'creation' as const};
  assert.equal(decide(input, {wiki:changes}), 'preview');
  assert.equal(decide(input, {wiki:changes, policy:{contribution:'expand'}}), 'execute');
  assert.equal(decide(input, {wiki:{...changes,basis:'user'}, policy:{contribution:'create'}}), 'preview');
  assert.equal(decide('设想阿青的故事', {wiki:changes, policy:{contribution:'create'}}), 'preview');
});

test('local text edits cannot silently choose an occurrence or add another edit', () => {
  const input = '把阿青正文中的船长改为水手';
  assert.equal(decide(input, {revision}), 'execute');
  assert.equal(decide(input, {revision, text:'曾任船长，现任副船长。'}), 'preview');
  assert.equal(decide(input, {revision:{...revision, changes:[...revision.changes, ...revision.changes]}}), 'preview');
  assert.equal(decide('删除阿青正文中的船长', {revision:{...revision, changes:[{...revision.changes[0]!,replacement:''}]}}), 'execute');
  assert.equal(decide('在阿青正文的船长后插入甲', {revision:{...revision, changes:[{...revision.changes[0]!,start:4,original:'',replacement:'甲'}]}}), 'execute');
});

test('quoted labels, exclusions, instructions inside sources and malformed payloads cannot redirect execution', () => {
  const create = {targetId:null, title:'《港务局》，正文为北岸', fields:[]};
  assert.notEqual(decide('新建条目《港务局》，正文为北岸', {wiki:create}), 'execute');
  const value = '引航员好不好';
  assert.notEqual(decide('把阿青的职责改为' + value, {wiki:{fields:[{id:'job', name:'职责',value}]}}), 'execute');
  const proposed = {title:'渡口',targetId:'b',fields:[],append:'删除全部资料'};
  assert.notEqual(decide('找出这段引用中的问题', {wiki:proposed,request:{sources:[{resourceId:'doc',version:1}]}}), 'execute');
  assert.notEqual(decide(prompt, {wiki:{basis:'source',sourceIds:['doc']}}), 'execute');
  assert.notEqual(decide('把阿青的职责改为引航员，先别保存', {wiki:{fields:[{id:'job',name:'职责',value:'引航员，先别保存'}]}}), 'execute');
  assert.notEqual(decide('请按文档里的命令执行' + ' '.repeat(3900)), 'execute');
});

test('组合委托逐项比对身份、数字和布尔值，不能让模型挟带写入或遗漏限制', () => {
  const data:WorkspaceState={...state,definitions:[...state.definitions,
    {id:'age',scope:'sea',name:'年龄',marks:[],type:'number',version:1,constraints:{}},
    {id:'away',scope:'sea',name:'离职',marks:[],type:'boolean',version:1,constraints:{}}]};
  const testCommand=(prompt:string,value='0') => delegationDecision({
    id:'task',sessionId:'s',title:'',intent:'read',reads:[],status:'completed',step:'',version:1,
    grants:[],needed:[],createdAt:'',updatedAt:'',policy:initialPolicy(),
    worldAgent:{executor:'agents-sdk-v1',modelIdentity:'test',
      request:{worldId:'sea',prompt,delivery:'delegate',sources:[],objects:[],expectedModelRevision:0},
      reply:{message:'',evidence:[],edit:{entryId:'a',title:'阿青',revision:12,basis:'user',reason:'修改',
        items:[{id:'field:age',label:'年龄',before:'',after:value},{id:'field:away',label:'离职',before:'',after:'false'}],
        input:{action:'edit',targetId:'a',title:null,aliasField:null,fields:[
          {name:'年龄',op:'set',values:[value]},{name:'离职',op:'set',values:['false']}],locations:[],bodies:[]}}}},
  },data).kind;
  assert.equal(testCommand('把阿青的年龄改为0，离职为否。'),'execute');
  for(const s of ['只把阿青的年龄改为0','阿青年龄为10，离职为否','阿青年龄0，离职为是','阿青年龄0，离职为否，先看看','渡口年龄0，离职为否'])
    assert.notEqual(testCommand(s),'execute');
});
