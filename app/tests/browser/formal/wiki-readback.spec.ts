import { test, expect } from '@playwright/test';
import { command } from '../../../client/wiki.ts';
import { commit, editEntry, pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';

for (const count of [0, 800, 1200]) {
  test(`Wiki 保存回读 · ${count} 份无关资源`, async ({ page, request }) => {
    const worldId = await seedWorld(request, '回读测量' + count);
    const id = await seedEntry(request, worldId, '回读条目');
    for (let offset = 0; offset < count; offset += 800) {
      await commit(request, command(await state(request), worldId, Array.from({ length: Math.min(count - offset, 800) }, (_, i) => ({
        type: 'resource.put', worldId, id: crypto.randomUUID(), path: `资料/${offset+i}.txt`,
        mime: 'text/plain', content: 'YQ==', space: true,
      }))));
    }
    if (!count) await page.setViewportSize({ width: 390, height: 844 });
    const listings:string[]=[];
    page.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/worlds/'+worldId+'/files'))listings.push(r.url())});
    await page.goto(pageFor(worldId, 'wiki', id));
    await editEntry(page);
    await tab(page).getByRole('button', { name: '正文源码' }).click();
    const source = tab(page).getByRole('textbox', { name: '条目Markdown源码' });
    await source.fill('保存回读' + count);
    const url = `**/api/core/worlds/${worldId}/entries/${id}?resources=linked`;
    let requests = 0;
    const responses: { bytes: number; resources: number; versions: number }[] = [];
    await page.route(url, async route => {
      requests++;
      const response = await route.fetch();
      const { resources, versions } = await response.json();
      responses.push({ bytes: (await response.body()).length, resources: resources.length, versions: versions.length });
      await route.fulfill({ response });
    });
    const start = Date.now();
    await page.getByRole('button', { name: '保存条目' }).click();
    await expect(tab(page).getByText('条目已保存，正文和字段一起生效')).toBeVisible();
    await expect(tab(page).getByText('保存回读' + count, { exact: true })).toBeVisible();
    const ms = Date.now() - start;
    // Include background refreshes scheduled after the success notice.
    await page.waitForTimeout(350);
    console.log(JSON.stringify({ count, requests, responses, ms }));
    expect(listings).toEqual([]);
    expect(requests).toBe(1);
    expect(responses).toHaveLength(1);
    expect(responses[0]?.versions).toBeGreaterThanOrEqual(1);
    expect(responses[0]?.resources).toBe(1);
    expect(responses[0]?.bytes).toBeLessThan(8000);
  });
}

test('成功提交后详情断线，保留原稿，重试同一回执并响应后续刷新', async ({ page, request }) => {
  const world = await seedWorld(request, '回读断线');
  const id = await seedEntry(request, world, '原稿');
  await page.goto(pageFor(world, 'wiki', id));
  await editEntry(page);
  await tab(page).getByRole('button', { name: '正文源码' }).click();
  const source = tab(page).getByRole('textbox', { name: '条目Markdown源码' });
  await source.fill('断线稿件');
  const url = `**/api/core/worlds/${world}/entries/${id}?resources=linked`;
  await page.route(url, route => route.abort());
  await page.getByRole('button', { name: '保存条目' }).click();
  const retry = page.getByRole('button', { name: '核对并重试原保存' });
  await expect(retry).toBeVisible();
  await expect(source).toHaveValue('断线稿件');
  const { revision } = await state(request);
  await page.unroute(url);
  await retry.click();
  await expect(tab(page).getByText('条目已保存，正文和字段一起生效')).toBeVisible();
  expect((await state(request)).revision).toBe(revision);
  const fresh = page.waitForResponse(url);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect((await fresh).ok()).toBe(true);
});
