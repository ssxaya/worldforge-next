import { expect, test } from '@playwright/test';
import { editEntry, pageFor, seedEntry, seedWorld, tab } from './workbench-fixtures.ts';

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
