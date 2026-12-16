import { expect, test } from '@playwright/test';

test('a new build warns without refreshing an open editor', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const { buildId } = await (await request.get('/web-version.json')).json();
  expect(buildId).toBeTruthy();
  await page.goto('/');
  await page.getByRole('link', { name: '创建世界' }).first().click();
  const draft = page.getByRole('textbox').first();
  await draft.fill('未保存的雾港');
  await expect(page.locator('.web-version-notice')).toHaveCount(0);
  await page.route('**/web-version.json', route => route.fulfill({ json: { buildId: 'next' } }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const dismiss = page.getByRole('button', { name: '知道了' });
  await expect(dismiss).toBeInViewport();
  await expect(draft).toBeFocused();
  await dismiss.press('Enter');
  await expect(draft).toHaveValue('未保存的雾港');
  await expect(dismiss).toHaveCount(0);
});
