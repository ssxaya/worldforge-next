import { expect, test } from '@playwright/test';

test('create from blank or idea, save and resume old text and uploaded Markdown, delete and restore', async ({ page, browser, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const create = page.getByRole('link', { name: '创建世界' });
  await page.goto('/');
  await create.click();
  await page.getByLabel('新条目名称').fill('古塔');
  await page.getByRole('button', { name: '添加条目' }).click();
  await page.getByLabel('新条目名称').fill('守塔人');
  await page.getByRole('button', { name: '添加条目' }).click();
  await expect(page.getByRole('list', { name: '待保存的条目' })).toContainText('古塔');
  await page.getByRole('button', { name: '确认创建' }).click();
  await expect(page).toHaveURL(/#world\/[\da-f-]+\/wiki\/index$/);
  await expect(page.getByRole('heading', { name: 'Wiki', exact: true })).toBeVisible();
  await expect(page.getByRole('tabpanel').getByRole('link', { name: '古塔', exact: true })).toBeVisible();
  await expect(page.getByRole('tabpanel').getByRole('link', { name: '守塔人', exact: true })).toBeVisible();
  for (const [name, notes] of [['旧稿世界', '粘贴的旧稿'], ['想法世界', '一座会移动的港口']] as const) {
    await page.goto('/#create/draft');
    await page.getByLabel('世界名称').fill(name);
    await page.getByLabel('世界设定').fill(notes);
    if (name === '旧稿世界') {
      await page.getByRole('button', { name: '构思', exact: true }).click();
      const materials = page.getByRole('dialog', { name: '构思材料' });
      await materials.getByLabel('添加 TXT 或 Markdown 旧稿').setInputFiles({
        name: '序章.md', mimeType: 'text/markdown', buffer: Buffer.from('# 上传的旧稿'),
      });
      await materials.getByRole('button', { name: '返回', exact: true }).click();
    }
    await page.getByRole('button', { name: '保存草案' }).click();
    await expect(page).toHaveURL(/#home\/drafts$/);
    await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
  }
  const context = await browser.newContext({ baseURL });
  try {
    const another = await context.newPage();
    await another.goto('/#home/drafts');
    await another.getByRole('link', { name: /^旧稿世界/ }).click();
    await expect(another.getByLabel('世界设定')).toHaveValue('粘贴的旧稿');
    await another.getByRole('button', { name: '确认创建' }).click();
    await expect(another).toHaveURL(/#world\/[\da-f-]+\/wiki\/index$/);
    await another.goto(another.url().replace('/wiki/index', '/space/files'));
    await another.getByRole('tabpanel').getByRole('link', { name: /序章.md/ }).click();
    await expect(another.getByRole('heading', { name: '上传的旧稿' })).toBeVisible();
    const switcher = another.getByRole('button', { name: '选择世界 · 旧稿世界' });
    await switcher.click();
    await another.getByRole('menuitem', { name: '旧稿世界' }).click({ button: 'right' });
    await expect(another.getByRole('dialog')).toHaveAccessibleName('删除「旧稿世界」？');
    await another.getByRole('button', { name: '取消', exact: true }).click();
    await switcher.click();
    await another.getByRole('menuitem', { name: '管理世界' }).click();
    await another.getByRole('button', { name: '删除 旧稿世界' }).click();
    await another.getByRole('button', { name: '删除世界', exact: true }).click();
    await expect(another).toHaveURL(/#home\/worlds$/);
    await another.getByRole('button', { name: '恢复 旧稿世界' }).click();
    await expect(another.getByRole('button', { name: '恢复 旧稿世界' })).toHaveCount(0);
    await another.getByRole('button', { name: '完成' }).click();
    await expect(another.getByRole('link', { name: '旧稿世界', exact: true })).toBeVisible();
  } finally { await context.close(); }
});
