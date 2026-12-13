import { expect, test } from '@playwright/test';
import { command, encodeText } from '../../../client/wiki.ts';
import { commit, pageFor, seedWorld, state } from './workbench-fixtures.ts';

test.use({ hasTouch: true, viewport: { width: 320, height: 760 }, reducedMotion: 'reduce' });

test('file picker scopes paths, paginates and blocks a thirteenth ordinary source', async ({ page, request }, info) => {
  const world = await seedWorld(request, '北海');
  await commit(request, command(await state(request), world, Array.from({ length: 25 }, (_, i) => ({
    type: 'resource.put' as const, id: crypto.randomUUID(), worldId: world, path: '北海/卷' + i + '/灯塔.txt',
    mime: 'text/plain', content: encodeText('塔' + i),
  }))));
  await page.goto(pageFor(world, 'space', 'files'));
  await page.getByRole('button', { name: 'AI', exact: true }).tap();
  const dock = page.locator('.assistant-dock');
  const attach = dock.getByRole('button', { name: '引用文件' });
  await attach.tap();
  await page.getByRole('button', { name: '空间', exact: true }).tap();
  const picker = page.getByRole('dialog', { name: '从空间引用' });
  const filter = picker.getByLabel('筛选空间文件');
  await expect(filter).toBeFocused();
  await filter.fill('卷12/');
  await expect(picker.getByRole('checkbox')).toHaveAccessibleName('北海/卷12/灯塔.txt · v1');
  await filter.fill('不存在');
  await expect(picker).toContainText('没有匹配的资料');
  await filter.clear();
  await expect(picker.getByRole('checkbox')).toHaveCount(12);
  await picker.getByRole('checkbox').first().tap();
  for (const item of (await picker.getByRole('checkbox').all()).slice(1)) await item.check();
  await picker.getByRole('button', { name: '下一页' }).tap();
  await expect(picker).toContainText('普通问答 · 已引用 12 / 12');
  await expect(picker.getByRole('checkbox').first()).toBeDisabled();
  await expect(picker).toContainText('已达到上限');
  expect(await picker.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('picker.png') });
  await page.keyboard.press('Escape');
  await expect(attach).toBeFocused();
  await dock.getByText(/本轮引用 12/).tap();
  await dock.getByRole('button', { name: /移除.*引用/ }).first().tap();
  await expect(dock).toContainText('本轮引用 11');
  await attach.tap();
  await page.getByRole('button', { name: '空间', exact: true }).tap();
  await expect(picker.getByRole('checkbox').first()).toBeEnabled();
  await page.keyboard.press('Escape');
  expect((await state(request)).resources.filter(r => r.worldId === world && r.space)).toHaveLength(25);
});

test('ordinary questions never replace a selection with a whole file or silently clip its end', async ({ page, request }) => {
  const world = await seedWorld(request, '原文边界');
  const id = crypto.randomUUID();
  await commit(request, command(await state(request), world, [{
    type: 'resource.put', id, worldId: world, path: '长卷.txt', mime: 'text/plain', content: encodeText('潮塔'.repeat(3500)),
  }]));
  await page.route('**/api/agent/model', route => route.fulfill({ json: {
    provider: 'custom', baseUrl: 'http://127.0.0.1', configured: true, revision: 1, model: 'test', usesApiKey: false,
  } }));
  const sent: unknown[] = [];
  await page.route('**/api/agent/actions', route => {
    sent.push(route.request().postDataJSON());
    return route.abort();
  });
  await page.setViewportSize({ width: 1440, height: 980 });
  await page.goto(pageFor(world, 'space', id));
  const original = page.locator('pre.wiki-source-preview');
  const quote = async (end: number) => {
    await original.evaluate((element, length) => {
      const range = document.createRange();
      range.setStart(element.firstChild!, 0);
      range.setEnd(element.firstChild!, length);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    }, end);
    await original.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '引用所选原文' }).click();
  };
  await quote(6001);
  const dock = page.locator('.assistant-dock');
  await dock.getByLabel('向 AI 提问').fill('保留原文');
  const send = dock.getByRole('button', { name: '发送给 AI' });
  await send.click();
  await expect(dock.getByRole('alert')).toContainText('最多 6000 字');
  await dock.getByRole('button', { name: /移除.*引用/ }).click();
  await quote(20);
  await page.getByRole('button', { name: '引用整个文件' }).click();
  await send.click();
  await expect(dock.getByRole('alert')).toContainText('请保留一个版本或选段');
  await expect(dock.getByLabel('向 AI 提问')).toHaveValue('保留原文');
  expect(sent).toHaveLength(0);
});
