import { test, expect } from '@playwright/test';
import { pageFor, seedWorld } from './workbench-fixtures.ts';

test('quick menu saves verified levels, recovers from conflict and dismisses outside', async ({ page, request }, info) => {
  const world = await seedWorld(request, '北岸');
  let settings = { configured: true, provider: 'deepseek', baseUrl: 'https://api.deepseek.com', usesApiKey: true,
    model: 'deepseek-flash', effortMode: 'auto', revision: 1, effortLevels: ['low', 'high'] };
  const changes: unknown[] = [];
  await page.route('**/api/agent/model/catalog', route => route.fulfill({ json: {
    models: [{ id: 'deepseek-flash' }, { id: 'new-model' }], fetchedAt: Date.now(), stale: false,
  } }));
  await page.route('**/api/agent/model', async route => {
    if (route.request().method() === 'PUT') {
      const data = route.request().postDataJSON();
      changes.push(data);
      if (changes.length === 2) {
        settings.revision++;
        return route.fulfill({ status: 409, json: { error: { code: 'VERSION_CONFLICT', message: '设置已更新' } } });
      }
      settings = { ...settings, model: data.model, effortMode: data.effortMode, revision: settings.revision + 1,
        effortLevels: data.model === 'new-model' ? [] : settings.effortLevels };
    }
    return route.fulfill({ json: settings });
  });
  await page.goto(pageFor(world, 'wiki', 'overview'));
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  await page.getByRole('button', { name: 'deepseek-flash' }).click();
  const menu = page.getByRole('dialog', { name: '模型快捷设置' });
  const effort = menu.getByRole('combobox', { name: '推理强度' });
  const model = menu.getByRole('combobox', { name: '切换默认模型' });
  await effort.click();
  await expect(page.getByRole('option', { name: '中', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: '高', exact: true }).click();
  await expect(effort).toContainText('高');
  await page.screenshot({ path: info.outputPath('quick.png') });
  await model.click();
  await page.getByRole('option', { name: 'new-model' }).click();
  await expect(menu.getByRole('alert')).toContainText('设置已更新');
  await expect(model).toContainText('deepseek-flash');
  await expect(effort).toContainText('高');
  await model.click();
  await page.getByRole('option', { name: 'new-model' }).click();
  await expect(model).toContainText('new-model');
  await expect(effort).toContainText('自动');
  await effort.click();
  await expect(page.getByRole('option')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await page.getByLabel('向 AI 提问').click();
  await expect(menu).toBeHidden();
  expect(changes).toMatchObject([
    { expectedRevision: 1, effortMode: 'high', model: 'deepseek-flash' },
    { expectedRevision: 2, effortMode: 'auto', model: 'new-model' },
    { expectedRevision: 3, effortMode: 'auto', model: 'new-model' },
  ]);
});
