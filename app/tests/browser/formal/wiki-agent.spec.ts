import {expect} from '@playwright/test';
import {test} from './agent-fixture.ts';
import {largeText} from './large-text.ts';
import { createServer } from 'node:http';
import { API } from '../../../contracts/api.ts';
import type { CollaborationView } from '../../../contracts/collaboration.ts';
import { bodyRefs, command, encodeText, resourceText, saveBody } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';

test.use({ reducedMotion: 'reduce', hasTouch: true });
test('Wiki search keeps drafts, reads only, and a separate proposal writes after approval', async ({ page, request }, testInfo) => {
  const world = await seedWorld(request, '雾海档案');
  const entry = await seedEntry(request, world, '伊莱恩');
  const offered: string[][] = [];
  let release!:()=>void;
  const finish=new Promise<void>(resolve=>{release=resolve;});
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    offered.push(input.tools.map((t: { function: { name: string } }) => t.function.name));
    const n = offered.length;
    const args = n === 4 ? { targetId: entry, title: '伊莱恩', append: '曾参加第一次魔法战争。', fields: [],
      relation: null, basis: 'user', reason: '按本轮补充的战时经历', sourceIds: [] } : { query: '伊莱恩' };
    const calls = [1, 3, 4].includes(n);
    const delta = calls ? { tool_calls: [{ id: 'call' + n, function: {
      name: n === 4 ? 'propose_wiki' : 'search_wiki', arguments: JSON.stringify(args) } }] } :
      { content: n === 2 ? '已有同名条目。' : '已提交追加建议。' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if(n===2){
      res.write('data: {"choices":[{"delta":{"content":"已有"}}]}\n\n');
      await finish;
      Object.assign(delta,{content:'同名条目。'});
    }
    res.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: calls ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  try {
    const address = provider.address();
    if (!address || typeof address === 'string') throw new Error('Missing port');
    const previous = await (await request.get('/api/agent/model')).json();
    const model = await request.put('/api/agent/model', { data: { provider: 'custom', baseUrl: 'http://127.0.0.1:' + address.port,
      model: 'world-agent-test', noApiKey: true, expectedRevision: previous.revision } });
    expect(model.ok(), await model.text()).toBe(true);
    const current = await (await request.get(API.collaboration)).json() as CollaborationView;
    const policy = await request.post('/api/agent/actions', { data: { type: 'policy.update', expectedVersion: current.defaults.version,
      policy: { configured: true, initiative: 'respond', contribution: 'organize', permissions: { read: 'allow', create: 'ask', modify: 'ask', delete: 'deny', save: 'ask', apply: 'ask' } } } });
    expect(policy.ok()).toBe(true);
    await page.goto(pageFor(world, 'wiki', entry));
    await page.getByRole('button', { name: '引用当前条目' }).tap();
    const input = page.getByLabel('向 AI 提问');
    const draft = '先给我看看补充伊莱恩曾参加第一次魔法战争的建议';
    await input.fill(draft);
    await page.getByRole('button', { name: '收起 AI' }).click();
    await page.getByRole('link', { name: '主页', exact: true }).first().click();
    await page.getByRole('button', { name: '搜索', exact: true }).tap();
    const dialog = page.getByRole('dialog', { name: '搜索世界' });
    const search = dialog.getByRole('button', { name: 'AI 搜索', exact: true });
    await expect(search).toBeDisabled();
    await dialog.getByLabel('搜索条目和资料').fill('伊莱恩');
    await search.press('Enter');
    await expect(input).toHaveValue('伊莱恩');
    await expect(page.getByText(/不附带草稿引用/)).toBeVisible();
    await expect(input).toBeFocused();
    await largeText(page.getByRole('complementary',{name:'AI 协作'}),testInfo,'search',input);
    expect(offered).toHaveLength(0);
    await input.press('Enter');
    try {
      await expect(page.getByRole('note').filter({hasText:'模型草稿 · 尚未核验'})).toBeVisible();
      await page.screenshot({path:testInfo.outputPath('streaming-draft.png')});
    } finally { release(); }
    await expect(page.getByText('已有同名条目。')).toBeVisible();
    await expect(page.getByRole('note').filter({hasText:'写入结果以操作回执为准'})).toBeVisible();
    expect(offered[0]?.sort()).toEqual(['inspect_world','query_text','query_wiki','read_version','search_wiki','search_world']);
    await expect(input).toHaveValue(draft);
    const view = await (await request.get(API.collaboration)).json() as CollaborationView;
    const turn = view.tasks.find(t => t.worldAgent?.request.worldId === world)?.worldAgent;
    expect(turn?.request).toMatchObject({ delivery: 'read', searchOnly: true, objects: [], sources: [] });
    await expect(page.getByRole('list', { name: '已引用的条目' })).toContainText('伊莱恩');
    await page.locator('.chat-references').getByRole('link', { name: /伊莱恩/ }).click();
    await expect(tab(page).getByRole('heading', { name: '伊莱恩' })).toBeVisible();
    await page.getByRole('button', { name: '引用当前条目' }).press('Enter');
    await expect(page.getByRole('list', { name: '已引用的条目' })).toContainText('伊莱恩');
    const revision = (await state(request)).revision;
    await input.press('Enter');
    const proposal = page.getByRole('region', { name: 'Wiki 修改建议' });
    await expect(proposal).toContainText('曾参加第一次魔法战争。');
    await page.setViewportSize({ width: 320, height: 800 });
    await proposal.scrollIntoViewIfNeeded();
    expect(await proposal.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await proposal.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('wiki-review.png') });
    expect(await proposal.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
    await proposal.getByRole('button', { name: '采纳 Wiki 修改' }).tap();
    const once = page.getByRole('button', { name: '仅本次', exact: true });
    await expect(once).toBeVisible();
    expect((await state(request)).revision).toBe(revision);
    await once.press('Enter');
    await expect(page.getByRole('button', { name: '撤回部分修改' })).toBeVisible();
    const after = await state(request);
    const ref = bodyRefs(after, after.objects.find(o => o.id === entry)!)[0]!;
    expect(resourceText(after, ref.resource, ref.version)).toBe('曾参加第一次魔法战争。');
    await proposal.getByRole('link', { name: '打开已保存的条目' }).tap();
    await expect(tab(page).getByText('曾参加第一次魔法战争。', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '展开导航' }).tap();
    await page.getByRole('dialog', { name: '工作台导航' }).getByRole('link', { name: '主页' }).tap();
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});

test('工作台从主页审阅正文、只采纳年份、重开并预览撤回', async ({page, request}) => {
  const world = await seedWorld(request,'雾海档案');
  const id = await seedEntry(request,world,'伊莱恩');
  const old = await state(request);
  const row = old.objects.find(o => o.id === id)!;
  const ref = bodyRefs(old,row)[0]!;
  const original = '档案写着 1221 年。伊莱恩于 1221 年加入灰烬骑士团，担任先锋。';
  await commit(request,saveBody(old,row,original,ref.fieldId,ref.resource));
  const source = {resourceId:crypto.randomUUID(),version:1};
  const year = '乙稿记载入队年份为 1223 年。', role = '职务记作斥候。';
  await commit(request,command(await state(request),world,[{
    type:'resource.put',id:source.resourceId,worldId:world,path:'资料/乙稿.txt',mime:'text/plain',content:encodeText(year+role),space:true,
  }]));
  const before = await state(request);
  const target = {resourceId:ref.resource, version:2};
  const calls = [
    ['search_wiki',{query:'伊莱恩'}],
    ['read_version',{...target,start:0,length:200}],
    ['read_version',{...source,start:0,length:year.length}],
    ['read_version',{...source,start:year.length,length:role.length}],
    ['propose_wiki_revision',{...target,targetId:id,changes:[
      {before:'伊莱恩于 ',original:'1221',after:' 年',replacement:'1223',reason:'按乙稿的入队年份调整第二处。',basis:'source',sources:[{...source,start:0,end:year.length}]},
      {before:'担任',original:'先锋',after:'。',replacement:'斥候',reason:'按乙稿核对职务。',basis:'source',sources:[{...source,start:year.length,end:year.length+role.length}]},
    ]}],
  ] as const;
  let turn = 0;
  const provider = createServer(async (req,res) => {
    for await (const _chunk of req) { /* consume request */ }
    const next = calls[turn++ % (calls.length + 1)];
    const delta = next ? {tool_calls:[{id:'call'+turn,function:{name:next[0],arguments:JSON.stringify(next[1])}}]}
      : {content:'请审阅两处修订。'};
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end('data: '+JSON.stringify({choices:[{delta,finish_reason:next ? 'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => provider.listen(0,'127.0.0.1',resolve));
  try {
    const address = provider.address();
    if (!address || typeof address === 'string') throw new Error('Missing port');
    const previous = await (await request.get('/api/agent/model')).json();
    expect((await request.put('/api/agent/model',{data:{provider:'custom',baseUrl:'http://127.0.0.1:'+address.port,
      model:'revision-test',noApiKey:true,expectedRevision:previous.revision}})).ok()).toBe(true);
    const current = await (await request.get(API.collaboration)).json() as CollaborationView;
    expect((await request.post('/api/agent/actions',{data:{type:'policy.update',expectedVersion:current.defaults.version,
      policy:{configured:true,initiative:'respond',contribution:'organize',permissions:{read:'allow',create:'ask',modify:'ask',delete:'deny',save:'ask',apply:'ask'}}}})).ok()).toBe(true);
    await page.goto(pageFor(world,'wiki','overview'));
    await page.getByRole('button',{name:'AI',exact:true}).click();
    const input = page.getByLabel('向 AI 提问');
    await input.fill('先给我看修订建议，只改伊莱恩第二句为 1223 年，另把先锋改为斥候');
    await input.press('Enter');
    const suggestions = page.getByRole('region',{name:'正文修订建议'});
    const proposal = suggestions.last();
    const review = proposal.getByRole('button',{name:'在正文审阅'});
    await expect(review).toBeVisible();
    await proposal.getByRole('link',{name:'打开条目'}).click();
    await expect(tab(page).locator('.wiki-prose')).toHaveText(original);
    await page.getByRole('button',{name:'编辑条目'}).click();
    await tab(page).getByText('正文源码').click();
    await tab(page).getByLabel('条目Markdown源码').fill('尚未保存');
    await review.click();
    await expect(proposal.getByRole('alert')).toContainText('未保存');
    await expect(tab(page).getByLabel('条目Markdown源码')).toHaveValue('尚未保存');
    page.once('dialog', d => d.accept());
    await page.getByText('取消编辑').click();
    await input.fill('另一份对话草稿');
    await page.getByRole('button',{name:'引用当前条目'}).click();
    await review.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('要求返工').click();
    await dialog.getByLabel('返工意见').fill('请核实纪年');
    await dialog.getByText('将当前项和意见放入草稿').click();
    await expect(input).toHaveValue(/请核实纪年/);
    await expect(page.getByText(/正文返工 · 不附带草稿引用/)).toBeVisible();
    await input.press('Enter');
    await expect(suggestions).toHaveCount(2);
    const tasks = (await (await request.get(API.collaboration)).json() as CollaborationView).tasks;
    const retry = tasks.findLast(t => t.worldAgent?.request.worldId === world)?.worldAgent;
    expect(retry?.request).toMatchObject({delivery:'preview',objects:[],sources:[],prompt:expect.stringContaining('请核实纪年')});
    await expect(input).toHaveValue('另一份对话草稿');
    await expect(page.getByRole('list',{name:'已引用的条目'})).toContainText('伊莱恩');
    await review.press('Enter');
    await expect(dialog.locator('del')).toHaveText(['1221','先锋']);
    await dialog.getByRole('button',{name:'接受',exact:true}).click();
    await dialog.getByRole('button',{name:'下一处'}).press('Enter');
    await dialog.getByRole('button',{name:'拒绝',exact:true}).tap();
    await dialog.getByText(/资料.乙稿/).click();
    await expect(dialog.locator('mark')).toHaveText(role);
    await page.screenshot({path:'test-results/wiki-reading/live-review.png'});
    await dialog.getByText('采纳后').click();
    const expected = original.replace('于 1221','于 1223');
    await expect(dialog.locator('.revision-paper')).toHaveText(expected);
    page.once('dialog', d => d.accept());
    await dialog.getByText('确认采纳 1 处').click();
    const approve = page.getByRole('button',{name:'仅本次',exact:true});
    await expect(approve).toBeVisible();
    expect((await state(request)).revision).toBe(before.revision);
    await approve.press('Enter');
    await expect(proposal).toContainText('已采纳 1 处');
    await expect(tab(page).locator('.wiki-prose')).toHaveText(expected);
    await expect(input).toHaveValue('另一份对话草稿');
    await page.screenshot({path:'test-results/wiki-reading/live-result.png'});
    await page.getByRole('button',{name:'收起 AI'}).click();
    await page.reload();
    await expect(tab(page).locator('.wiki-prose')).toHaveText(expected);
    await tab(page).getByRole('tab',{name:'关系'}).click();
    await tab(page).getByRole('link',{name:'查看修改历史'}).click();
    await tab(page).getByRole('button',{name:'查看变更'}).first().click();
    await tab(page).getByText(/仅查阅 · Wiki 正文/).click();
    await expect(tab(page).locator('mark')).toHaveText([original,year,role]);
    for (const [label, excerpt] of [['采纳依据',year],['仅查阅',role]] as const) {
      const summary = tab(page).locator('summary').filter({hasText:label + ' · 资料/乙稿.txt'});
      await summary.click();
      const [popup] = await Promise.all([page.waitForEvent('popup'),summary.locator('..').getByRole('link',{name:'定位资料选段'}).click()]);
      await expect(tab(popup).locator('mark')).toHaveText(excerpt);
      await popup.close();
    }
    await page.screenshot({path:'test-results/wiki-reading/live-evidence.png'});
    await tab(page).getByRole('button',{name:'撤回本次操作'}).click();
    await expect(dialog.getByText('确认恢复')).toBeEnabled();
    await page.screenshot({path:'test-results/wiki-reading/live-undo.png'});
    await dialog.getByText('确认恢复').click();
    await expect(dialog).toContainText('已恢复');
    const after = await state(request);
    const final = bodyRefs(after,after.objects.find(o => o.id === id)!)[0]!;
    expect(resourceText(after,final.resource,final.version)).toBe(original);
    expect(after.revision).toBe(before.revision+2);
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});
