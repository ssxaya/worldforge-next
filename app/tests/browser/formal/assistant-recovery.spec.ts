import { expect, test } from '@playwright/test';
import { newWorld } from '../../../client/wiki.ts';
import { commit, pageFor, state } from './workbench-fixtures.ts';

test('reading a long paused task leaves recovery controls clear in docked and floating chat', async ({ page, request }) => {
  const world = newWorld(await state(request), '雾港', '');
  await commit(request, world.command);
  const id = crypto.randomUUID(), sessionId = crypto.randomUUID();
  await page.route('**/api/agent/state', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.sessions.push({ id: sessionId, name: '雾港旧稿整理'.repeat(8), policy: data.defaults });
    data.tasks.push({
      id, sessionId, status: 'paused', title: '整理', version: 7, hasSavedProposal: true,
      step: '对照城门和钟楼守卫名单。'.repeat(50) + '已保留 26 条目',
      needed: [], reads: [], grants: [], conversation: {
        mode: 'apply', phase: 'foundation', materials: { mode: 'quick', budget: 30 },
        worldId: world.worldId, quotes: [], prompt: '核实人物姓名',
      },
    });
    await route.fulfill({ response, json: data });
  });
  await page.setViewportSize({ width: 320, height: 760 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(pageFor(world.worldId, 'create', 'draft'));
  await page.addStyleTag({ content: 'html { font-size: 20px !important }' });
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  const dock = page.locator('.assistant-dock');
  const viewport = dock.locator('.assistant-scroll [data-slot="scroll-area-viewport"]');
  const latest = dock.getByRole('button', { name: '回到最新消息' });
  for (const toggle of ['浮动 AI 面板', '停靠 AI 面板']) {
    await expect(dock.getByRole('button', { name: '结束本轮' })).toBeVisible();
    await expect(viewport).toContainText('已保留 26 条目');
    await viewport.evaluate(el => { el.scrollTop = 0; });
    await expect(latest).toBeVisible();
    expect(await viewport.evaluate(el => el.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(await latest.evaluate(el => el.getBoundingClientRect().top));
    await latest.press('Enter');
    await expect(latest).toBeHidden();
    await expect(dock.getByRole('button', { name: '继续原任务' })).toBeInViewport();
    await expect(dock.getByRole('button', { name: '结束生成并审阅已有候选' })).toBeInViewport();
    await dock.getByRole('button', { name: toggle }).press('Enter');
  }
});
