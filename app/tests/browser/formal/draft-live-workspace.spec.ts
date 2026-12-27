import { expect, test } from '@playwright/test';
import { newWorld, newObject } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, state } from './workbench-fixtures.ts';

test('draft table searches locally and remembers the chosen view per world', async ({ page, request }) => {
  const { worldId, command } = newWorld(await state(request), '灯火群岛', '海灯不灭');
  await commit(request, command);
  const a = await seedEntry(request, worldId, '灯塔');
  const b = await seedEntry(request, worldId, '守夜人');
  await commit(request, newObject(await state(request), worldId, '驻守', 'relation', [b], [a]).command);
  const before = (await state(request)).revision;
  await page.goto(pageFor(worldId, 'create', 'draft'));
  const table = page.getByRole('table', {name:'草案条目'});
  await expect(table.getByRole('row', {name:/灯塔/})).toContainText('1');
  await page.getByRole('searchbox', {name:'搜索名称或类型'}).fill('灯');
  await expect(table.getByRole('rowheader')).toHaveCount(1);
  await page.getByRole('button', { name:'概览', exact:true }).click();
  await expect(page.getByText('2 个条目 · 1 条关系')).toBeVisible();
  await page.reload();
  await expect(page.getByText('2 个条目 · 1 条关系')).toBeVisible();
  await page.getByRole('button', { name:'表格', exact:true }).click();
  await expect(table.getByRole('rowheader')).toHaveCount(2);
  expect((await state(request)).revision).toBe(before);
});
