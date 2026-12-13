import { expect, test, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { pageFor, seedWorld, state } from './workbench-fixtures.ts';

const textFile = (body: string, name = '航线.txt') => ({
  name, mimeType: 'text/plain', buffer: Buffer.from(body),
});
async function choose(page: Page, files: ReturnType<typeof textFile>[]) {
  await page.getByRole('button', { name: '引用文件' }).click();
  await page.getByRole('button', { name: '文件和文件夹' }).click();
  const pending = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '从电脑添加文件' }).click();
  await (await pending).setFiles(files);
}

test('chat saves originals automatically, reuses bytes and retains previous versions without sending', async ({ page, request }, info) => {
  const world = await seedWorld(request, '东方群岛');
  await page.setViewportSize({ width: 320, height: 760 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(pageFor(world, 'space', 'files'));
  const dock = page.locator('.assistant-dock');
  const sent: string[] = [];
  page.on('request', req => { if (req.url().endsWith('/api/agent/actions')) sent.push(req.postData()!); });
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  const input = dock.getByLabel('向 AI 提问');
  await input.fill('先保留问题');
  await choose(page, []);
  const picker = page.getByRole('dialog', { name: '添加', exact: true });
  await expect(picker).toContainText('东方群岛');
  await expect(picker).toContainText('资料/导入/');
  expect(await picker.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('upload-picker.png') });
  await page.keyboard.press('Escape');
  const saved = async () => (await state(request)).resources.filter(r => r.worldId === world && r.space);
  expect(await saved()).toHaveLength(0);
  const first = textFile('从东港出发。');
  await choose(page, [first, textFile('灯塔', '地标.md')]);
  const quotes = dock.getByRole('list', { name: '已引用的资料' });
  await expect(quotes).toContainText('资料/导入/航线.txt · v1');
  await expect(quotes).toContainText('资料/导入/地标.md · v1');
  const original = (await saved()).find(file => file.path.endsWith('航线.txt'))!;
  await choose(page, [first]);
  await expect(dock.locator('.chat-upload')).toHaveCount(0);
  await expect(quotes.getByRole('listitem')).toHaveCount(2);
  await quotes.getByRole('button', { name: /移除.*航线/ }).click();
  expect(await saved()).toHaveLength(2);
  await choose(page, [textFile('从南港出发。')]);
  await expect(quotes).toContainText('资料/导入/航线.txt · v2');
  expect((await saved()).find(f => f.id === original.id)?.version).toBe(2);
  await expect(input).toHaveValue('先保留问题');
  await choose(page, [textFile('空白前的有效文件', '其他.txt'), textFile('', '空白.txt')]);
  await expect(dock.getByRole('alert')).toContainText('空文件');
  await dock.getByRole('button', { name: '放弃本次引用' }).click();
  expect(await saved()).toHaveLength(2);
  await choose(page, Array.from({ length: 11 }, (_, i) => textFile('卷', i + '.txt')));
  await expect(dock.getByRole('alert')).toContainText('最多引用 12 份');
  expect(await saved()).toHaveLength(2);
  expect(sent).toHaveLength(0);
});

test('adding a folder keeps the relative path in space and chat', async ({ page, request }, info) => {
  const world = await seedWorld(request, '旧稿群岛');
  await page.goto(pageFor(world, 'space', 'files'));
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  await mkdir(info.outputPath('旧稿', '北岛'), { recursive: true });
  await writeFile(info.outputPath('旧稿', '北岛', '港口.md'), '从北港出发。');
  await page.getByRole('button', { name: '引用文件' }).click();
  await page.getByRole('button', { name: '文件和文件夹' }).click();
  const pending = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '添加文件夹', exact: true }).click();
  await (await pending).setFiles(info.outputPath('旧稿'));
  await expect(page.getByRole('list', { name: '已引用的资料' })).toContainText('资料/导入/旧稿/北岛/港口.md · v1');
  expect((await state(request)).resources.some(r => r.worldId === world && r.path === '资料/导入/旧稿/北岛/港口.md')).toBe(true);
});

test('lost chat save receipt retries the same operation and adds only the verified version', async ({ page, request }) => {
  const world = await seedWorld(request, '重试群岛');
  await page.route('**/api/agent/model', route => route.fulfill({ json: {
    provider: 'custom', baseUrl: 'http://127.0.0.1', configured: true, revision: 1, model: 'input-test', usesApiKey: false,
  } }));
  await page.goto(pageFor(world, 'space', 'files'));
  const ids: string[] = [];
  await page.route('**/api/core/commands', async route => {
    ids.push(route.request().postDataJSON().operationId);
    if (ids.length > 1) return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBeTruthy();
    return route.abort();
  });
  const open = page.getByRole('button', { name: 'AI', exact: true });
  await open.click();
  const dock = page.locator('.assistant-dock');
  await dock.getByLabel('向 AI 提问').fill('稍后发送');
  await choose(page, [textFile('很长的航线'.repeat(41000))]);
  const retry = dock.getByRole('button', { name: '核对并重试原保存' });
  await expect(retry).toBeVisible();
  await expect(dock.getByRole('button', { name: '发送给 AI' })).toBeDisabled();
  await expect(dock.getByRole('list', { name: '已引用的资料' })).toHaveCount(0);
  await dock.getByRole('button', { name: '收起 AI' }).click();
  await open.click();
  await retry.click();
  await expect(dock.getByRole('list', { name: '已引用的资料' })).toContainText('航线.txt · v1');
  await expect(dock.getByRole('button', { name: '发送给 AI' })).toBeEnabled();
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
  expect((await state(request)).resources.filter(r => r.worldId === world && r.space)).toHaveLength(1);
});

test('switching worlds while a chat upload is in flight keeps the attachment in its original world', async ({ page, request }) => {
  const a = await seedWorld(request, '甲岛');
  const b = await seedWorld(request, '乙岛');
  await page.goto(pageFor(a, 'space', 'files'));
  const dock = page.locator('.assistant-dock');
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  let resume!: () => void;
  const hold = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/api/space/upload', async route => {
    await hold;
    await route.continue();
  });
  await choose(page, [textFile('甲岛私有资料')]);
  await expect(dock.locator('.chat-upload')).toBeVisible();
  const visit = async (world: string) => {
    await page.evaluate(url => { location.hash = url; }, pageFor(world, 'space', 'files').slice(1));
    await expect(page).toHaveURL(new RegExp(world + '/space/files'));
  };
  try {
    await visit(b);
    await expect(dock.locator('.chat-upload')).toHaveCount(0);
    await dock.getByLabel('向 AI 提问').fill('乙岛草稿');
  } finally { resume(); }
  await expect.poll(async () => (await state(request)).resources.filter(r => r.worldId === a && r.space).length).toBe(1);
  expect((await state(request)).resources.filter(r => r.worldId === b && r.space)).toHaveLength(0);
  await expect(dock.getByLabel('向 AI 提问')).toHaveValue('乙岛草稿');
  await expect(dock.getByRole('list', { name: '已引用的资料' })).toHaveCount(0);
  await visit(a);
  await expect(dock.getByRole('list', { name: '已引用的资料' })).toContainText('航线.txt · v1');
});

test('a changed version after chat save never becomes an unrequested attachment', async ({ page, request }) => {
  const world = await seedWorld(request, '版本群岛');
  await page.goto(pageFor(world, 'space', 'files'));
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  const dock = page.locator('.assistant-dock');
  let saved = false;
  await page.route('**/api/core/commands', async route => {
    const result = await route.fetch();
    saved = true;
    await route.fulfill({ response: result });
  });
  await page.route('**/api/core/worlds/*/files', async route => {
    const result = await route.fetch();
    if (!saved) return route.fulfill({ response: result });
    const listing = await result.json();
    listing.files[0].version++;
    return route.fulfill({ json: listing });
  });
  await choose(page, [textFile('原定内容')]);
  await expect(dock.getByRole('alert')).toContainText('位置或版本已变化');
  await expect(dock.getByRole('button', { name: '重试上传' })).toHaveCount(0);
  await expect(dock.getByRole('list', { name: '已引用的资料' })).toHaveCount(0);
  expect((await state(request)).resources.filter(r => r.worldId === world && r.space)).toHaveLength(1);
});
