import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { API } from '../../../contracts/api.ts';
import type { CollaborationView } from '../../../contracts/collaboration.ts';
import { command, encodeText, newObject } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, seedWorld, state } from './workbench-fixtures.ts';

test('formal graph references launch a check shared by assistant, space and tasks', async ({ page, request }) => {
  let release!: () => void;
  const finish = new Promise<void>(resolve => { release = resolve; });
  const old = '魔法协会只负责资助法师塔。', newer = '魔法协会负责管理法师塔。';
  let interpretationCount = 0;
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const search = (id: string, name: string, args: object) => ({ tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }] });
    let calls = false, delta;
    if (!input.tools) {
      interpretationCount++;
      const { excerpts } = JSON.parse(input.messages.at(-1).content);
      await finish;
      delta = { content: JSON.stringify({ conclusion: 'conflict', explanation: '资助与管理职责不同。',
        citations: [old, newer].map(quote => ({ index: excerpts.findIndex((item: { excerpt: string }) => item.excerpt.includes(quote)), quote })) }) };
    } else {
      const tools = input.messages.filter((item: { role: string }) => item.role === 'tool');
      calls = tools.length < 2;
      delta = tools.length === 0 ? search('search', 'search_world', { query: '魔法协会' }) : tools.length === 1
        ? search('propose', 'propose_check', { question: '核对协会的管理权' }) : { content: '旧稿只写资助，新稿写管理。' };
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const address = provider.address();
  if (!address || typeof address === 'string') throw new Error('Fixture server has no TCP port.');
  try {
    const previous = await (await request.get('/api/agent/model')).json();
    const model = await request.put('/api/agent/model', { data: { provider: 'custom', baseUrl: `http://127.0.0.1:${address.port}`, model: 'world-agent-test', noApiKey: true, expectedRevision: previous.revision } });
    expect(model.ok(), await model.text()).toBe(true);
    const world = await seedWorld(request, '全局检查验收世界');
    const tower = await seedEntry(request, world, '法师塔');
    const association = await seedEntry(request, world, '魔法协会');
    await commit(request, newObject(await state(request), world, '可能管理', 'relation', [association], [tower]).command);
    const documents = [['旧稿.md', old], ['新稿.md', newer]] as const;
    await commit(request, command(await state(request), world, documents.map(([path, text]) => ({ type: 'resource.put', id: crypto.randomUUID(), worldId: world,
      path, mime: 'text/markdown', content: encodeText(text) }))));
    const current = await (await request.get(API.collaboration)).json() as CollaborationView;
    const policy = await request.post('/api/agent/actions', { data: { type: 'policy.update', expectedVersion: current.defaults.version,
      policy: { configured: true, initiative: 'suggest', contribution: 'expand', permissions: { read: 'allow', create: 'ask', modify: 'ask', delete: 'deny', save: 'ask', apply: 'ask' } } } });
    expect(policy.ok(), await policy.text()).toBe(true);

    await page.goto(pageFor(world, 'wiki', 'graph'));
    await expect(page.getByRole('heading', { name: '关系图' })).toBeVisible();
    const node = page.getByRole('button', { name: '选择 法师塔', exact: true });
    await node.press('Enter');
    await expect(node).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '选择 魔法协会', exact: true }).click();
    await node.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '把所选条目加入引用' }).click();
    await expect(page.getByRole('list', { name: '已引用的条目' })).toContainText('法师塔');
    await expect(page.getByRole('list', { name: '已引用的条目' })).toContainText('魔法协会');
    await page.getByLabel('向 AI 提问').fill('旧稿里有没有证据说协会管理这座塔？');
    await page.getByRole('button', { name: '发送给 AI' }).click();
    await expect(page.getByText('旧稿只写资助，新稿写管理。', { exact: true })).toBeVisible();
    const accepted = page.getByRole('button', { name: '同意并开始检查' });
    await accepted.dblclick();
    const seen = page.locator('.assistant-task-state').filter({ hasText: '正在比较已获准的原文' });
    await expect(seen).toBeVisible();
    const id = await seen.getAttribute('data-task-id');
    expect(id).toBeTruthy();

    await page.getByRole('link', { name: '在检查页查看' }).click();
    await expect(page.getByRole('heading', { name: '一致性检查' })).toBeVisible();
    await expect(page.getByRole('tabpanel').locator(`[data-task-id="${id}"]`)).toContainText('正在比较已获准的原文');
    await page.evaluate(hash => { location.hash = hash; }, pageFor(world, 'tasks', 'queue').slice(1));
    await expect(page.getByRole('tabpanel').locator(`[data-task-id="${id}"]`)).toContainText('正在比较已获准的原文');
    release();
    await expect(page.getByRole('tabpanel').locator(`[data-task-id="${id}"]`)).toContainText('检查结果已保存');
    await expect(page.locator(`.assistant-task-state[data-task-id="${id}"]`).filter({ hasText: '检查已完成' })).toBeVisible();
    expect(interpretationCount).toBe(1);

    await page.getByRole('button', { name: '收起 AI' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(pageFor(world, 'space', 'checks'));
    const check = page.getByRole('tabpanel').locator(`[data-task-id="${id}"]`);
    await expect(check.getByText(old, { exact: true })).toBeVisible();
    await check.getByRole('button', { name: '保留分歧' }).click();
    await expect(check).toContainText('已记录保留分歧');
    await page.reload();
    await expect(check).toContainText('已记录保留分歧');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  } finally {
    release();
    provider.closeAllConnections();
    await new Promise<void>((resolve, reject) => provider.close(error => error ? reject(error) : resolve()));
  }
});
