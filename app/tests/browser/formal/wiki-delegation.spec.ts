import {expect} from '@playwright/test';
import {test} from './agent-fixture.ts';
import { createServer } from 'node:http';
import { API } from '../../../contracts/api.ts';
import type { CollaborationView } from '../../../contracts/collaboration.ts';
import { command } from '../../../client/wiki.ts';
import { commit, editEntry, pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';

test.use({ reducedMotion: 'reduce', hasTouch: true });
for (const save of ['allow', 'ask', 'deny'] as const) {
  test('委托修改职务 · 保存权限 ' + save, async ({ page, request }, testInfo) => {
    const world = await seedWorld(request, '雾海档案');
    const entry = await seedEntry(request, world, '洛塔');
    const field = crypto.randomUUID();
    await commit(request, command(await state(request), world, [
      { type: 'definition.put', definition: { id: field, scope: world, name: '职务', type: 'text', marks: [], constraints: {} } },
      { type: 'object.update', id: entry, set: { [field]: ['先锋'] } },
    ]));
    const revision = (await state(request)).revision;
    const view = async () => (await (await request.get(API.collaboration)).json()) as CollaborationView;
    const calls = [
      ['search_wiki', { query: '洛塔' }],
      ['propose_wiki', { targetId: entry, title: '洛塔', append: '', fields: [{ name: '职务', value: '守灯人' }],
        relation: null, basis: 'user', reason: '作者指定职务', sourceIds: [] }],
    ] as const;
    let turn = 0;
    const provider = createServer(async (req, res) => {
      for await (const _chunk of req) { /* consume request */ }
      const next = calls[turn++];
      const delta = next ? { tool_calls: [{ id: 'call' + turn, function: { name: next[0], arguments: JSON.stringify(next[1]) } }] }
        : { content: '已核实原职务。' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: next ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    try {
      const address = provider.address();
      if (!address || typeof address === 'string') throw new Error('Missing port');
      const previous = await (await request.get('/api/agent/model')).json();
      expect((await request.put('/api/agent/model', { data: { provider: 'custom', baseUrl: 'http://127.0.0.1:' + address.port,
        model: 'delegation-test', noApiKey: true, expectedRevision: previous.revision } })).ok()).toBe(true);
      expect((await request.post('/api/agent/actions', { data: { type: 'policy.update', expectedVersion: (await view()).defaults.version,
        policy: { configured: true, initiative: 'respond', contribution: 'organize',
          permissions: { read: 'allow', create: 'allow', modify: 'allow', delete: 'allow', save, apply: 'allow' } } } })).ok()).toBe(true);
      await page.goto(pageFor(world, 'wiki', entry));
      if (save === 'allow') {
        await page.getByRole('link', { name: '主页', exact: true }).first().click();
        await page.getByRole('button', { name: 'AI', exact: true }).click();
      } else {
        await page.getByRole('button', { name: '引用当前条目' }).tap();
        if (save === 'ask') {
          await editEntry(page);
          await tab(page).getByRole('button', { name: '正文源码' }).click();
          await tab(page).getByLabel('条目Markdown源码').fill('未保存手稿');
        }
      }
      const input = page.getByLabel('向 AI 提问');
      if (save === 'allow') await page.route('**' + API.activity, route => route.abort(), { times: 1 });
      await input.fill('把洛塔的职务改成守灯人');
      await expect(page.getByRole('button', { name: '发送给 AI' })).toBeEnabled();
      await page.screenshot({ path: testInfo.outputPath('before.png') });
      await input.press('Enter');
      const result = page.getByRole('region', { name: 'Wiki 修改建议' });
      await expect(result).toContainText('职务 · 先锋 → 守灯人');
      await expect(result.getByRole('button', { name: '采纳 Wiki 修改' })).toHaveCount(0);
      if (save !== 'allow') {
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(result).toContainText(save === 'ask' ? '等你授权' : '权限禁止');
        await expect(page.locator('.permission-card li')).toHaveCount(1);
        await expect(page.locator('.permission-card li')).toContainText('保存');
        expect((await state(request)).revision).toBe(revision);
        await page.screenshot({ path: testInfo.outputPath('permission.png') });
        if (save === 'deny') {
          await expect(page.getByRole('button', { name: '本对话允许保存' })).toHaveCount(0);
          await page.getByRole('button', { name: '不授权' }).tap();
          await expect(result).toContainText('已取消');
          expect((await state(request)).revision).toBe(revision);
          await page.screenshot({ path: testInfo.outputPath('rejected.png') });
          return;
        }
        await page.getByRole('button', { name: '仅本次', exact: true }).press('Enter');
      }
      await expect(result).toContainText('已写入 · 版本 ' + (revision + 1));
      if (save === 'allow') {
        const retry = result.getByRole('button', { name: '重新核对回执' });
        await expect(retry).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('verification-error.png') });
        const verified = page.waitForResponse(response => response.url().endsWith(API.activity) && response.ok());
        await retry.press('Enter');
        await verified;
        await expect(retry).toHaveCount(0);
      }
      await result.locator('summary').filter({ hasText: '本次权限' }).press('Enter');
      await expect(result).toContainText('按我的指令进行');
      expect(await result.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('written.png') });
      const after = await state(request);
      expect(after.revision).toBe(revision + 1);
      expect(after.objects.find(o => o.id === entry)?.fields[field]).toEqual(['守灯人']);
      const tasks = (await view()).tasks;
      const parent = tasks.find(t => t.worldAgent?.request.worldId === world)?.worldAgent;
      expect(parent?.request).toMatchObject({ delivery: 'delegate' });
      expect(tasks.filter(t => t.wikiEdit?.worldId === world && t.receipt)).toHaveLength(1);
      if (save === 'ask') {
        await page.setViewportSize({ width: 1440, height: 900 });
        await expect(tab(page).getByLabel('条目Markdown源码')).toHaveValue('未保存手稿');
        await expect(tab(page).getByText(/本地输入保留/)).toBeVisible();
        return;
      }
      await result.getByRole('link', { name: '打开已保存的条目' }).tap();
      await expect(tab(page).getByRole('heading', { name: '洛塔' })).toBeVisible();
      await result.getByRole('link', { name: '查看本次历史' }).click();
      await expect(tab(page).locator('[data-revision="' + (revision + 1) + '"]')).toHaveAttribute('open', '');
      await page.getByRole('button', { name: '收起 AI' }).click();
      await page.reload();
      await page.getByRole('button', { name: 'AI', exact: true }).click();
      await result.getByRole('button', { name: '撤回本次操作' }).press('Enter');
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('确认恢复')).toBeEnabled();
      await page.screenshot({ path: testInfo.outputPath('undo.png') });
      await dialog.getByText('确认恢复').click();
      await expect(dialog).toContainText('已恢复');
      const final = await state(request);
      expect(final.revision).toBe(revision + 2);
      expect(final.objects.find(o => o.id === entry)?.fields[field]).toEqual(['先锋']);
    } finally {
      provider.closeAllConnections();
      await new Promise<void>(resolve => provider.close(() => resolve()));
    }
  });
}
