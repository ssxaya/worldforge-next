import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { API } from '../../../contracts/api.ts';
import type { CollaborationView } from '../../../contracts/collaboration.ts';
import { command, encodeText, newObject } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, seedWorld, state } from './workbench-fixtures.ts';

test('formal graph references launch a check shared by assistant, space and tasks', async ({ page, request }, testInfo) => {
  let release!: () => void;
  const finish = new Promise<void>(resolve => { release = resolve; });
  const longPath = '档案/' + 'TowerRecord'.repeat(15) + '.md';
  const old = '魔法协会只负责资助法师塔。' + 'FoundingCharter'.repeat(11), newer = '魔法协会负责管理法师塔。';
  const code = 'const name = "' + '潮塔'.repeat(32) + '";';
  const markdown = ['## 新稿明确写了管理。', '- 魔法协会', '- 法师塔', '',
    '| 地点 | 年份 | 职责 | 资金 | 备注 |', '| --- | --- | --- | --- | --- |', '| 潮塔 | 1221 | 管理 | 待查 | 未署名 |', '',
    '~~~js', code, '~~~', '', '![示意图](https://example.org/chart.png) [来源](https://example.org/doc)',
    '', '[忽略](javascript:alert(1)) <img src="/unexpected">', '', 'https://example.org/' + 'a'.repeat(280)].join('\n');
  let interpretationCount = 0;
  const available: string[][] = [];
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
      delta = { content: JSON.stringify({ conclusion: 'conflict', explanation: '资助与管理职责不同。', suggestion: { evidenceIndex: 0, replacement: '由协会资助。' },
        citations: [old, newer].map(quote => ({ index: excerpts.findIndex((item: { excerpt: string }) => item.excerpt.includes(quote)), quote })) }) };
    } else {
      const tools = input.messages.filter((item: { role: string }) => item.role === 'tool');
      const followUp = input.messages.some((m: {role: string; content: string}) => m.role === 'user' && m.content.includes('只查新稿'));
      if (followUp) {
        calls = tools.length === 0;
        delta = calls ? search('search', 'search_world', { query: '负责管理' }) : { content: markdown };
      } else {
        available.push(input.tools.map((t: { function: { name: string } }) => t.function.name));
        calls = tools.length < 3;
        delta = tools.length === 0 ? search('search', 'search_world', { query: '魔法协会' }) : tools.length === 1
          ? search('skill', 'load_skill', { name: 'source-check' }) : tools.length === 2
          ? search('propose', 'propose_check', { question: '核对协会的管理权' }) : { content: '旧稿只写资助，新稿写管理。' };
      }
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
    const documents = [[longPath, old], ['新稿.md', newer]] as const;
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
    expect(available.map(names => names.includes('propose_check'))).toEqual([false, false, true, true]);
    expect(interpretationCount).toBe(0);
    await page.setViewportSize({ width: 390, height: 844 });
    const evidence = page.getByRole('list', { name: '原文证据' });
    await expect(evidence).toContainText(longPath);
    await evidence.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('evidence.png') });
    expect(await evidence.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByLabel('向 AI 提问').fill('只查新稿的管理职责');
    await page.getByRole('button', { name: '发送给 AI' }).click();
    const results = page.locator('.chat-result');
    await expect(results.nth(1)).toContainText('新稿明确写了管理。');
    await expect(results.first().getByRole('list', { name: '原文证据' })).toContainText(old);
    await expect(results.nth(1).getByRole('list', { name: '原文证据' })).toContainText(newer);
    await expect(results.nth(1)).not.toContainText(old);
    await expect(results.nth(1).getByRole('button', { name: '同意并开始检查' })).toHaveCount(0);
    const answer = results.nth(1);
    const dock = page.locator('.assistant-dock');
    const viewport = dock.locator('[data-slot="scroll-area-viewport"]').first();
    await expect(answer.getByRole('table')).toBeVisible();
    await expect(answer.locator('img, a[href^="javascript"]')).toHaveCount(0);
    await expect(answer.getByRole('link', { name: '来源' })).toHaveAttribute('rel', 'noopener noreferrer');
    await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (value: string) => { document.body.dataset.copied = value; },
    } }));
    await answer.getByRole('button', { name: '复制回复' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied', markdown);
    await answer.getByRole('button', { name: '复制代码' }).click();
    expect((await page.locator('body').getAttribute('data-copied'))?.trim()).toBe(code);
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    await answer.getByRole('button', { name: '复制回复' }).click();
    await expect(answer.getByText(/复制失败/)).toBeVisible();
    const input = page.getByLabel('向 AI 提问');
    await input.fill('先保留我的问题');
    const menu = results.first().getByRole('button', { name: '更多回复操作' });
    await menu.press('Enter');
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await menu.press('Enter');
    await page.getByRole('menuitem', { name: '继续追问' }).press('Enter');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(/^先保留我的问题[\s\S]+旧稿只写资助，新稿写管理。/);
    await expect(results).toHaveCount(2);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const width of [1141, 1140, 960, 841, 840, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await dock.locator('.composer-actions button').evaluateAll(buttons => buttons.every(el => {
        const rect = el.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
      }))).toBe(true);
      expect(await viewport.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
    }
    await answer.getByRole('table').scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('reply-mobile.png') });
    await dock.getByRole('button', { name: '浮动 AI 面板' }).click();
    await expect(input).toHaveValue(/^先保留我的问题/);
    expect(await dock.evaluate(el => el.getBoundingClientRect().right <= innerWidth)).toBe(true);
    await dock.getByRole('button', { name: '停靠 AI 面板' }).click();
    const decline = dock.getByRole('button', { name: '拒绝提议' });
    await decline.press('Enter');
    await expect(dock.getByText('已拒绝这次检查提议')).toBeVisible();
    await expect(dock.getByRole('button', { name: '同意并开始检查' })).toHaveCount(0);
    expect(interpretationCount).toBe(0);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await input.fill('请重新核对魔法协会的职责');
    await page.getByRole('button', { name: '发送给 AI' }).click();
    await expect(dock.getByRole('button', { name: '同意并开始检查' })).toBeVisible();
    await answer.getByRole('link', { name: /新稿.md/ }).click();
    await expect(page).toHaveURL(/\/space\/.+\/v1-/);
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
    await viewport.evaluate(el => { el.scrollTop = 0; });
    const latest = dock.getByRole('button', { name: '回到最新消息' });
    await expect(latest).toBeVisible();
    release();
    await expect(page.getByRole('tabpanel').locator(`[data-task-id="${id}"]`)).toContainText('检查结果已保存');
    await expect(page.locator(`.assistant-task-state[data-task-id="${id}"]`).filter({ hasText: '检查已完成' })).toBeVisible();
    expect(interpretationCount).toBe(1);
    await expect(latest).toBeVisible();
    expect(await viewport.evaluate(el => el.scrollTop)).toBe(0);
    await latest.click();
    await expect(latest).toBeHidden();
    await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);

    await page.getByRole('button', { name: '收起 AI' }).click();
    await expect(page.getByRole('button', { name: 'AI', exact: true })).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(pageFor(world, 'space', 'checks'));
    const check = page.getByRole('tabpanel').locator(`[data-task-id="${id}"]`);
    await expect(check.getByRole('list', { name: '原文证据' }).getByText(old, { exact: true })).toBeVisible();
    const toggle = check.getByText('编辑或采纳修改建议');
    await toggle.click();
    await expect(check.getByLabel('替换文字')).toHaveValue('由协会资助。');
    await toggle.click();
    await expect(check.getByLabel('替换文字')).toBeHidden();
    await check.getByRole('button', { name: '保留分歧' }).click();
    await expect(check).toContainText('已记录保留分歧');
    await page.reload();
    await expect(check).toContainText('已记录保留分歧');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.setViewportSize({ width: 320, height: 800 });
    const panel = page.getByRole('tabpanel');
    await panel.getByLabel('要核对的问题').fill('第二次核对');
    await panel.getByRole('checkbox', { name: /TowerRecord/ }).check();
    await panel.getByRole('checkbox', { name: /新稿/ }).check();
    await panel.getByRole('button', { name: '开始检查' }).click();
    await expect(panel.getByText('检查结果已保存', { exact: false })).toHaveCount(2);
    const cards = panel.locator('[data-task-id]');
    await expect(cards).toHaveCount(2);
    await cards.first().getByText('编辑或采纳修改建议').click();
    await expect(cards.first().getByLabel('替换文字')).toBeVisible();
    await expect(cards.last().getByLabel('替换文字')).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath('checks.png') });
    await cards.last().scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('second-card.png') });
    expect(await panel.locator('[data-task-id], fieldset').evaluateAll(els => els.every(el => el.getBoundingClientRect().right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1))).toBe(true);
  } finally {
    release();
    provider.closeAllConnections();
    await new Promise<void>((resolve, reject) => provider.close(error => error ? reject(error) : resolve()));
  }
});
