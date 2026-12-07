import { expect, test } from '@playwright/test';
import { command, newObject, newWorld, valuesFor } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, state } from './workbench-fixtures.ts';

test('the draft structure dialog saves edits and hides workflow fields from quick management', async ({ page, request }) => {
  const { worldId, command: create } = newWorld(await state(request), '星塔草案', '旧设定');
  await commit(request, create);
  const keeper = await seedEntry(request, worldId, '值夜人');
  const tower = await seedEntry(request, worldId, '星塔');
  const relation = newObject(await state(request), worldId, '驻守', 'relation', [keeper], [tower]);
  await commit(request, relation.command);
  const duplicates = ['source', 'target'].map(mark => ({ type: 'definition.put' as const, definition: {
    id: crypto.randomUUID(), scope: worldId, name: mark === 'source' ? '关系起点' : '关系目标',
    type: 'reference' as const, marks: [mark as 'source' | 'target'], constraints: {},
  } }));
  await commit(request, command(await state(request), worldId, duplicates));
  await page.goto(pageFor(worldId, 'create', 'draft'));
  await page.getByRole('button', { name: '编辑条目与关系', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '编辑条目与关系' });
  await expect(dialog).toHaveCSS('animation-name', 'draft-dialog-in');
  await dialog.getByRole('button', { name: '添加关系' }).click();
  await expect(dialog.locator('.draft-table-view')).toHaveCSS('animation-name', 'draft-view-in');
  await dialog.getByLabel('关系名称').fill('登记');
  for (const [label, value] of [['起点', '星塔'], ['终点', '值夜人']]) {
    await dialog.getByRole('combobox', { name: label }).click();
    await page.getByRole('option', { name: value, exact: true }).click();
  }
  await dialog.getByRole('button', { name: '加入本次编辑' }).click();
  await dialog.getByRole('button', { name: '保存并完成' }).click();
  await expect(dialog).toBeHidden();
  const saved = await state(request);
  const record = saved.objects.find(object => object.worldId === worldId && valuesFor(saved, object, 'title')[0] === '登记');
  expect(record && valuesFor(saved, record, 'source')).toEqual([{ ref: tower }]);
  expect(record && valuesFor(saved, record, 'target')).toEqual([{ ref: keeper }]);
  expect(saved.definitions.filter(d => d.scope === worldId && d.marks.some(mark => mark === 'source' || mark === 'target'))).toHaveLength(4);
  await page.reload();
  const graph = page.getByRole('region', { name: '条目关系图' });
  const edge = graph.getByRole('button', { name: '编辑关系 登记：星塔 → 值夜人' });
  await expect(edge).toBeVisible();
  await expect(edge.locator('path[marker-end]')).toHaveCount(1);
  await edge.press('Enter');
  await expect(dialog.getByRole('combobox', { name: '起点' })).toHaveText('星塔');
  await expect(dialog.getByRole('combobox', { name: '终点' })).toHaveText('值夜人');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(edge).toBeFocused();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '管理字段' }).click();
  const fields = page.getByRole('dialog', { name: '管理字段' });
  await expect(fields).toHaveCSS('animation-name', 'none');
  await expect(page.locator('.draft-edit-overlay')).toHaveCSS('animation-name', 'none');
  await expect(fields.getByText('设置此世界的字段', { exact: true })).toBeVisible();
  await fields.getByRole('combobox', { name: '字段', exact: true }).click();
  await expect(page.getByRole('option', { name: /关系起点|关系目标|创建进度|正文|名称/ })).toHaveCount(0);
  await page.getByRole('option', { name: '新建字段' }).click();
  await fields.getByLabel('字段名称').fill('值班同伴');
  await fields.getByRole('combobox', { name: '类型' }).click();
  await page.getByRole('option', { name: '条目引用', exact: true }).click();
  await fields.getByRole('button', { name: '保存到草案' }).click();
  await expect(fields).toBeHidden();
  expect((await state(request)).definitions).toContainEqual(expect.objectContaining({ name: '值班同伴', type: 'reference', scope: worldId }));
  await page.getByRole('link', { name: '世界设定', exact: true }).click();
  await expect(page.getByRole('heading', { name: '世界设定', exact: true })).toBeVisible();
  await expect(page.getByRole('tabpanel', { name: '世界设定' }).getByText('旧设定', { exact: true })).toBeVisible();
});

test('a relationship can be deleted from the draft without deleting either endpoint', async ({ page, request }) => {
  const { worldId, command: create } = newWorld(await state(request), '删除关系草案', '');
  await commit(request, create);
  const tower = await seedEntry(request, worldId, '北塔');
  const keeper = await seedEntry(request, worldId, '守塔人');
  const relation = newObject(await state(request), worldId, '值守', 'relation', [keeper], [tower]);
  await commit(request, relation.command);
  await page.goto(pageFor(worldId, 'create', 'draft'));
  const edge = page.getByRole('button', { name: /编辑关系 值守/ });
  const dialog = page.getByRole('dialog', { name: '编辑条目与关系' });
  const deleteButton = dialog.getByRole('button', { name: '删除关系', exact: true });
  await edge.press('Enter');
  await deleteButton.click();
  await expect(dialog.getByRole('button', { name: '返回编辑' })).toBeFocused();
  await dialog.getByRole('button', { name: '返回编辑' }).click();
  await expect(deleteButton).toBeFocused();
  expect((await state(request)).objects.some(item => item.id === relation.id)).toBe(true);
  await deleteButton.click();
  await dialog.getByRole('button', { name: '确认删除关系' }).click();
  await expect(dialog).toBeHidden();
  await expect(edge).toHaveCount(0);
  await expect(page.getByRole('button', { name: '编辑条目与关系', exact: true })).toBeFocused();
  await page.reload();
  await expect(page.getByRole('button', { name: '编辑 北塔' })).toBeVisible();
  await expect(page.getByRole('button', { name: '编辑 守塔人' })).toBeVisible();
  await expect(edge).toHaveCount(0);
  const stored = await state(request);
  expect(stored.objects.filter(item => [tower, keeper, relation.id].includes(item.id)).map(item => item.id).sort()).toEqual([tower, keeper].sort());
});

test('direct edit retries the same draft save after the response is lost', async ({ page, request }) => {
  const { worldId, command: create } = newWorld(await state(request), '重试草案', '');
  await commit(request, create);
  const entry = await seedEntry(request, worldId, '旧塔');
  const operations: string[] = [];
  await page.route('**/api/core/commands', async route => {
    operations.push(route.request().postDataJSON().operationId);
    if (operations.length === 1) {
      const committed = await route.fetch();
      expect(committed.ok()).toBe(true);
      await route.abort();
    } else await route.continue();
  });
  await page.goto(pageFor(worldId, 'create', 'draft'));
  await page.getByRole('button', { name: '编辑条目与关系', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑条目与关系' });
  await editor.getByRole('button', { name: '编辑 旧塔', exact: true }).click();
  await editor.getByLabel('条目名称').fill('新塔');
  await editor.getByRole('button', { name: '保存到草案' }).click();
  await expect(page.getByRole('alert')).toContainText('保存结果待核对');
  const retry = page.getByRole('button', { name: '核对并重试原保存' });
  await expect(retry).toBeFocused();
  await retry.click();
  await expect(page.getByText('世界草案已保存', { exact: true })).toBeVisible();
  expect(operations).toHaveLength(2);
  expect(operations[0]).toBe(operations[1]);
  const saved = await state(request);
  expect(valuesFor(saved, saved.objects.find(object => object.id === entry)!, 'title')).toEqual(['新塔']);
});

test('a rejected draft save keeps the edit and focuses the error', async ({ page, request }) => {
  const { worldId, command: create } = newWorld(await state(request), '失败后保留草案', '');
  await commit(request, create);
  const entry = await seedEntry(request, worldId, '旧塔');
  await page.route('**/api/core/commands', route => route.fulfill({
    status: 422, json: { error: { code: 'INVALID_CHANGE', message: '条目名称不符合约束。' } },
  }), { times: 1 });
  await page.goto(pageFor(worldId, 'create', 'draft'));
  await page.getByRole('button', { name: '编辑 旧塔', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑条目与关系' });
  await editor.getByLabel('条目名称').fill('新塔');
  await editor.getByRole('button', { name: '保存到草案' }).click();
  const error = page.getByRole('alert');
  await expect(error).toContainText('条目名称不符合约束');
  await expect(error).toBeFocused();
  const saved = await state(request);
  expect(valuesFor(saved, saved.objects.find(object => object.id === entry)!, 'title')).toEqual(['旧塔']);
  await page.getByRole('button', { name: '编辑 新塔', exact: true }).click();
  await expect(editor.getByLabel('条目名称')).toHaveValue('新塔');
});
