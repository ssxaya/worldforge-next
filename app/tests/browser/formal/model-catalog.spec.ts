import { expect, test } from '@playwright/test';

test.use({ hasTouch: true });
test('keyless discovery keeps manual input on empty results, refresh errors and conflicting saves', async ({ page }) => {
  let saves = 0;
  let lists = 0;
  await page.route('**/api/agent/model', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: {
      provider: 'custom', model: '', baseUrl: '', configured: false, usesApiKey: false, revision: 0,
    } });
    saves++;
    expect(route.request().postDataJSON()).toMatchObject({ model: 'typed', noApiKey: true, effortMode: 'default' });
    return route.fulfill({ status: 409, json: { error: { code: 'VERSION_CONFLICT', message: '连接版本已更改' } } });
  });
  await page.route('**/api/agent/model/catalog', route => {
    const body = route.request().postDataJSON();
    expect(body.noApiKey).toBe(true);
    expect(body.apiKey).toBeUndefined();
    lists++;
    return body.refresh ? route.fulfill({ status: 429, json: { error: { code: 'MODEL_CATALOG_BUSY', message: '请稍后刷新' } } })
      : route.fulfill({ json: { models: [], fetchedAt: Date.now(), stale: false } });
  });
  await page.goto('/');
  await page.getByRole('link', { name: '设置', exact: true }).tap();
  await page.getByRole('link', { name: '模型连接' }).tap();
  const form = page.getByRole('region', { name: '模型连接表单' });
  await form.getByLabel('兼容接口地址').fill('http://127.0.0.1:9876/v1');
  await form.getByLabel('不使用 API 密钥').tap();
  await expect(form.getByText('可手动填写模型 ID')).toBeVisible();
  await form.getByLabel('模型名称').fill('typed');
  await form.getByRole('button', { name: '刷新型号' }).tap();
  await expect(form.getByText(/请稍后刷新/)).toBeVisible();
  await form.getByText('高级设置', { exact: true }).tap();
  await form.getByRole('combobox', { name: '新任务推理强度' }).click();
  await page.getByRole('option', { name: '使用服务默认' }).click();
  expect(saves).toBe(0);
  await form.getByRole('button', { name: '保存连接设置' }).tap();
  await expect(form.getByText('连接版本已更改')).toBeVisible();
  await expect(form.getByLabel('模型名称')).toHaveValue('typed');
  expect(saves).toBe(1);
  expect(lists).toBe(2);
});
