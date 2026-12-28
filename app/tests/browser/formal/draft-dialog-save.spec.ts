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
  await page.getByRole('button', { name: '展开关系图谱', exact: true }).click();
  const graph = page.getByRole('region', { name: '关系图谱' });
  const edge = graph.getByRole('button', { name: '编辑关系 登记：星塔 → 值夜人' });
  await expect(edge).toBeVisible();
  const arrows = graph.locator('path[marker-end]');
  await expect(arrows).toHaveCount(2);
  await expect(arrows.filter({hasText:'登记'})).toHaveCount(1);
  await expect(arrows.filter({hasText:'驻守'})).toHaveCount(1);
  await edge.press('Enter');
  await expect(dialog.getByRole('combobox', { name: '起点' })).toHaveText('星塔');
  await expect(dialog.getByRole('combobox', { name: '终点' })).toHaveText('值夜人');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(edge).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button',{name:'展开关系图谱'})).toBeFocused();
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
  await page.getByRole('button', { name: '展开关系图谱', exact: true }).click();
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
  await page.getByRole('button', { name: '展开关系图谱' }).click();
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
  await page.getByRole('button', { name: '展开关系图谱', exact: true }).click();
  await page.getByRole('button', { name: '编辑 旧塔', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑条目与关系' });
  await editor.getByLabel('条目名称').fill('新塔');
  await editor.getByRole('button', { name: '保存到草案' }).click();
  const error = page.getByRole('alert');
  await expect(error).toContainText('条目名称不符合约束');
  await expect(error).toBeFocused();
  const saved = await state(request);
  expect(valuesFor(saved, saved.objects.find(object => object.id === entry)!, 'title')).toEqual(['旧塔']);
  await page.getByRole('button',{name:'展开关系图谱'}).click();
  await page.getByRole('button', { name: '编辑 新塔', exact: true }).click();
  await expect(editor.getByLabel('条目名称')).toHaveValue('新塔');
});

test('multi-row created world graph, list and long field scopes stay readable at narrow widths', async ({ page, request }, testInfo) => {
  const { worldId, command: create } = newWorld(await state(request), '群岛草案', '白塔', undefined, 'created');
  await commit(request, create);
  const fieldName = 'ArchiveSection'.repeat(5);
  await commit(request, command(await state(request), worldId, ['global', worldId].map((scope, i) => ({
    type: 'definition.put' as const, definition: { id: crypto.randomUUID(), scope, type: 'text' as const,
      name: fieldName + i, marks: [], constraints: {} },
  }))));
  const ids = [];
  for (let i = 0; i < 10; i++) ids.push(await seedEntry(request, worldId, '白塔守望者议事会第' + i + '席'));
  for (const [i, j] of [[0, 1], [2, 3], [0, 3], [2, 1]] as const) {
    await commit(request, newObject(await state(request), worldId, '负责守望灯塔的第' + i + j + '号议席', 'relation', [ids[i]!], [ids[j]!]).command);
  }
  await page.goto(pageFor(worldId, 'create', 'draft'));
  const graph = page.getByRole('region', { name: '条目关系图' });
  await expect(graph.locator('.draft-graph-node')).toHaveCount(10);
  await expect(graph.locator('.draft-graph-line[marker-end]')).toHaveCount(4);
  expect(new Set(await graph.locator('.draft-graph-node text:first-of-type').allTextContents()).size).toBe(10);
  expect(new Set(await graph.locator('.draft-graph-edge-label').allTextContents()).size).toBe(4);
  const edge = graph.getByRole('button', { name: /编辑关系 负责守望灯塔的第03号议席/ });
  await edge.focus();
  await expect(edge).toHaveAttribute('data-highlighted', 'true');
  const svg = graph.locator('svg.draft-graph');
  expect(await svg.evaluate(el => Math.abs(el.getBoundingClientRect().width - el.parentElement!.clientWidth))).toBeLessThan(1);
  const fades = await svg.evaluate(el => {
    const box = (el as SVGSVGElement).viewBox.baseVal;
    return [...el.querySelectorAll('linearGradient')].flatMap((gradient, i) => {
      const stops = gradient.querySelectorAll('stop');
      const size = i ? box.height : box.width;
      return [stops[1]!.offset.baseVal * size, (1 - stops[2]!.offset.baseVal) * size];
    });
  });
  expect(fades.map(Math.round)).toEqual([16, 16, 16, 16]);
  await graph.screenshot({ path: testInfo.outputPath('graph.png') });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await graph.evaluate(el => el.scrollWidth > el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await graph.getByRole('button', { name: '编辑 白塔守望者议事会第0席' }).press('Enter');
  const picker = page.getByRole('combobox', { name: '附加已有字段' });
  await picker.click();
  const menu = page.getByRole('listbox');
  await expect(menu).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('fields.png') });
  for (const scope of ['全局', '本世界']) {
    const option = menu.getByRole('option').filter({ hasText: fieldName }).filter({ hasText: scope });
    await expect(option).toBeVisible();
    expect(await option.evaluate(el => {
      const tag = el.querySelector('.draft-field-option-scope')!.getBoundingClientRect();
      const name = el.querySelector('.draft-field-option-name')!;
      return tag.right <= innerWidth && tag.left >= 0 && name.scrollWidth <= name.clientWidth + 1;
    })).toBe(true);
  }
  await menu.getByRole('option').filter({ hasText: fieldName + '1' }).click();
  await expect(picker).toContainText('本世界');
  expect(await picker.evaluate(el => {
    const scope = el.querySelector('.draft-field-option-scope')!.getBoundingClientRect();
    const trigger = el.getBoundingClientRect();
    return scope.left >= trigger.left && scope.right <= trigger.right;
  })).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('button', { name: '列表', exact: true }).click();
  const list = page.getByRole('list', { name: '条目与关系列表' });
  await expect(list.getByRole('listitem')).toHaveCount(14);
  await page.screenshot({ path: testInfo.outputPath('list.png') });
  await expect(list).toContainText('负责守望灯塔的第03号议席');
  expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});
