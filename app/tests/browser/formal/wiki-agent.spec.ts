import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { API } from '../../../contracts/api.ts';
import type { CollaborationView } from '../../../contracts/collaboration.ts';
import { bodyRefs, resourceText } from '../../../client/wiki.ts';
import { pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';

test.use({ reducedMotion: 'reduce', hasTouch: true });
test('Wiki search keeps drafts, reads only, and a separate proposal writes after approval', async ({ page, request }, testInfo) => {
  const world = await seedWorld(request, '雾海档案');
  const entry = await seedEntry(request, world, '伊莱恩');
  const offered: string[][] = [];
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
    const draft = '补充伊莱恩曾参加第一次魔法战争';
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
    expect(offered).toHaveLength(0);
    await input.press('Enter');
    await expect(page.getByText('已有同名条目。')).toBeVisible();
    expect(offered[0]?.sort()).toEqual(['read_version','search_wiki','search_world']);
    await expect(input).toHaveValue(draft);
    const view = await (await request.get(API.collaboration)).json() as CollaborationView;
    const turn = view.tasks.find(t => t.worldAgent?.request.worldId === world)?.worldAgent;
    expect(turn?.request).toMatchObject({ searchOnly: true, objects: [], sources: [] });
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
