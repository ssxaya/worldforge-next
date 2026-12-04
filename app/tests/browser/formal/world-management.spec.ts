import { expect, test } from '@playwright/test';
import { command, encodeText } from '../../../client/wiki.ts';
import { commit, editEntry, pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';

test('copied dashboard reads real Wiki data and the favorite restores after reload', async ({ page, request }) => {
  const world = await seedWorld(request, '仪表盘验收');
  const entry = await seedEntry(request, world, '继续阅读的真实条目');
  await page.goto(pageFor(world, 'home', 'worlds'));
  const dashboard = tab(page);
  await expect(dashboard.locator('.overview-grid a')).toHaveCount(4);
  await expect(dashboard.getByRole('link', { name: /Wiki 条目 1/ })).toBeVisible();
  await expect(dashboard.getByRole('link', { name: '继续阅读的真实条目' })).toHaveAttribute('href', pageFor(world, 'wiki', entry).slice(1));
  await expect(dashboard.getByText('任务动态')).toBeVisible();
  const switcher = page.getByRole('button', { name: '选择世界 · 仪表盘验收' });
  await switcher.press('Enter');
  await page.getByRole('menuitem', { name: '收藏当前世界' }).press('Enter');
  const favorite = page.getByRole('navigation', { name: '工作台导航' }).getByRole('link', { name: '仪表盘验收' });
  await expect(switcher).toBeFocused();
  await page.reload();
  await expect(favorite).toBeVisible();
  await page.getByRole('button', { name: '选择世界 · 仪表盘验收' }).click();
  await page.getByRole('menuitem', { name: '取消收藏当前世界' }).click();
  await expect(favorite).toHaveCount(0);
});

test('nested file folders support the keyboard and keep their state across views', async ({ page, request }) => {
  const world = await seedWorld(request, '资料目录验收');
  await commit(request, command(await state(request), world, [{
    type: 'resource.put', id: crypto.randomUUID(), worldId: world, path: '资料/观测/星光.md',
    mime: 'text/markdown', content: encodeText('实际观测记录'),
  }]));
  await page.goto(pageFor(world, 'space', 'files'));
  const tree = page.getByRole('navigation', { name: '资料目录', exact: true });
  const folder = tree.getByRole('button', { name: '观测', exact: true });
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
  await folder.focus();
  await page.keyboard.press('Space');
  await expect(folder).toHaveAttribute('aria-expanded', 'false');
  await expect(tree.getByRole('link', { name: '星光.md' })).not.toBeVisible();
  await page.getByRole('link', { name: '主页', exact: true }).click();
  await page.getByRole('tab', { name: '资料', exact: true }).click();
  await expect(folder).toHaveAttribute('aria-expanded', 'false');
  await folder.press('Enter');
  await expect(tree.getByRole('link', { name: '星光.md' })).toBeVisible();
});

test('right-click confirms recoverable world deletion and keeps another tab’s Wiki draft', async ({ page, browser, baseURL, request }) => {
  const world = await seedWorld(request, '临时恢复验收');
  const entry = await seedEntry(request, world, '要保留的条目');
  const other = await browser.newContext({ baseURL });
  try {
    const draft = await other.newPage();
    await draft.goto(pageFor(world, 'wiki', entry));
    await editEntry(draft);
    await tab(draft).getByRole('button', { name: '正文源码' }).click();
    await tab(draft).getByRole('textbox', { name: '条目Markdown源码' }).fill('当前草稿');
    await page.goto(pageFor(world, 'home', 'worlds'));
    const switcher = page.getByRole('button', { name: /选择世界/ });
    const requestDelete = async () => {
      await switcher.click();
      await page.getByRole('menuitem', { name: '临时恢复验收' }).click({ button: 'right' });
      await expect(page.getByRole('dialog')).toHaveAccessibleName('删除「临时恢复验收」？');
    };
    await requestDelete();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(switcher).toBeFocused();
    await requestDelete();
    await page.getByRole('button', { name: '删除世界', exact: true }).click();
    await expect(page).toHaveURL(/#home\/worlds$/);
    await draft.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(draft.getByText(/此世界已删除/)).toBeVisible();
    await switcher.click();
    await expect(page.getByRole('menuitem', { name: '临时恢复验收' })).toHaveCount(0);
    await page.getByRole('menuitem', { name: '管理世界' }).click();
    await page.getByRole('button', { name: '恢复 临时恢复验收' }).click();
    await expect(page.getByRole('button', { name: '恢复 临时恢复验收' })).toHaveCount(0);
    await draft.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(tab(draft).getByRole('textbox', { name: '条目Markdown源码' })).toHaveValue('当前草稿');
  } finally { await other.close(); }
});
