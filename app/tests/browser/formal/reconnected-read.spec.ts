import { expect, test } from '@playwright/test';
import { command, encodeText } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, seedWorld, state } from './workbench-fixtures.ts';

test('empty, offline and recovered worlds, Wiki and file deep links', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByText('还没有世界。')).toBeVisible();
  await expect(page.getByRole('link', { name: '创建世界' })).toBeVisible();
  await page.route('**/api/core/worlds', route => route.abort());
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('读取失败');
  await page.unroute('**/api/core/worlds');
  const world = await seedWorld(request, '读取验收');
  const other = await seedWorld(request, '可切换世界');
  const entry = await seedEntry(request, world, '真实条目');
  const file = crypto.randomUUID();
  await commit(request, command(await state(request), world, [{
    type: 'resource.put', id: file, worldId: world, path: '资料/真实资料.md',
    mime: 'text/markdown', content: encodeText('来自临时 SQLite'),
  }]));
  await page.getByRole('button', { name: '重试' }).click();
  await page.getByRole('link', { name: '读取验收' }).click();
  await page.getByRole('link', { name: '真实条目' }).click();
  await expect(page).toHaveURL(pageFor(world, 'wiki', entry));
  await page.reload();
  await expect(page.getByRole('heading', { name: '真实条目', exact: true })).toBeVisible();
  await page.goto('/#wiki/' + world + '/' + entry);
  await expect(page.getByRole('heading', { name: '真实条目', exact: true })).toBeVisible();
  await page.goto(pageFor(world, 'space', 'files'));
  await page.getByRole('navigation', { name: '资料目录' }).getByRole('link', { name: '真实资料.md' }).click();
  await page.reload();
  await expect(page).toHaveURL(pageFor(world, 'space', file));
  await expect(page.getByText('来自临时 SQLite')).toBeVisible();
  await page.getByRole('button', { name: '选择世界 · 读取验收' }).click();
  await page.getByRole('menuitem', { name: '可切换世界' }).click();
  await expect(page).toHaveURL(pageFor(other, 'home', 'worlds'));
});
