import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { bodyRefs, command, editWorld, encodeText, resourceText, saveBody } from '../../../client/wiki.ts';
import { commit, editEntry, pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';

function gate() {
  let release = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

test('formal home can save a draft and continue it in an independent browser context', async ({ page, browser, baseURL }) => {
  const paths: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/core/')) paths.push(new URL(request.url()).pathname); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '我的世界' })).toBeVisible();
  await expect(page.getByRole('link', { name: '创建世界', exact: true })).toBeVisible();
  expect(paths).toContain('/api/core/worlds');
  expect([...new Set(paths)]).toEqual(['/api/core/worlds']);
  await tab(page).getByRole('link', { name: '创建世界', exact: true }).click();
  await tab(page).getByRole('textbox', { name: '世界名称' }).fill('我的塔');
  await tab(page).getByRole('textbox', { name: '世界设定' }).fill('起初只有一盏灯');
  await tab(page).getByRole('button', { name: '保存草案' }).click();
  await expect(page).toHaveURL(/#home\/drafts$/);
  const other = await browser.newContext({ baseURL });
  try {
    const reopened = await other.newPage();
    await reopened.goto('/');
    await tab(reopened).getByRole('link', { name: /我的塔.*草案/ }).click();
    await expect(tab(reopened).getByRole('textbox', { name: '世界设定' })).toHaveValue('起初只有一盏灯');
    await tab(reopened).getByRole('textbox', { name: '世界设定' }).fill('灯已经点亮');
    await tab(reopened).getByRole('button', { name: '确认创建', exact: true }).click();
    await expect(reopened).toHaveURL(/\/wiki\/index$/);
    await reopened.reload();
    await expect(tab(reopened).getByRole('heading', { name: 'Wiki', exact: true })).toBeVisible();
    const created = await state(reopened.request);
    const worldId = new URL(reopened.url()).hash.split('/')[1];
    const root = created.objects.find(object => object.id === worldId);
    const body = bodyRefs(created, root!)[0]!;
    expect(resourceText(created, body.resource, body.version)).toBe('灯已经点亮');
  } finally { await other.close(); }
  expect(paths).not.toContain('/api/core/snapshot');
});

test('a failed world-list read has its own retry state and world input survives a failed save', async ({ page }) => {
  await page.route('**/api/core/worlds', route => route.abort());
  await page.goto('/');
  await expect(tab(page).getByRole('alert')).toContainText('读取失败');
  await expect(tab(page).getByText('还没有世界。', { exact: true })).toHaveCount(0);
  await page.unroute('**/api/core/worlds');
  await tab(page).getByRole('button', { name: '重试', exact: true }).click();
  await expect(tab(page).getByRole('alert')).toHaveCount(0);
  await tab(page).getByRole('link', { name: '创建世界' }).click();
  await tab(page).getByRole('textbox', { name: '世界名称' }).fill('断线时的草案');
  await page.route('**/api/core/commands', route => route.abort());
  await tab(page).getByRole('button', { name: '保存草案' }).click();
  await expect(tab(page).getByRole('alert')).toContainText('输入仍保留');
  await expect(tab(page).getByRole('textbox', { name: '世界名称' })).toHaveValue('断线时的草案');
  await page.unroute('**/api/core/commands');
  await tab(page).getByRole('button', { name: '核对并重试原保存' }).click();
  await expect(page).toHaveURL(/#home\/drafts$/);
  await expect(tab(page).getByRole('link', { name: /断线时的草案/ })).toBeVisible();
});

test('narrow formal navigation can create a blank world and reconcile a lost draft receipt', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 840 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.getByRole('button', { name: '展开导航' }).click();
  const drawer = page.getByRole('dialog', { name: '工作台导航' });
  await drawer.getByRole('button', { name: /选择世界 ·/ }).click();
  await page.getByRole('menuitem', { name: '创建世界', exact: true }).click();
  await expect(tab(page).getByRole('heading', { name: '世界草案' })).toBeVisible();
  const before = await state(request);
  const requests: string[] = [];
  await page.route('**/api/core/commands', async route => {
    const body = route.request().postData()!;
    requests.push(body);
    if (requests.length === 1) { expect((await route.fetch()).ok()).toBe(true); await route.abort(); }
    else await route.continue();
  });
  await tab(page).getByRole('button', { name: '保存草案' }).click();
  await tab(page).getByRole('button', { name: '核对并重试原保存' }).click();
  await expect(page).toHaveURL(/#home\/drafts$/);
  expect(new Set(requests).size).toBe(1);
  expect((await state(request)).worlds.length).toBe(before.worlds.length + 1);
  await page.unroute('**/api/core/commands');
  const saved = (await state(request)).worlds.find(world => !before.worlds.some(old => old.id === world.id));
  await page.goto(pageFor(saved!.id, 'create', 'draft'));
  await tab(page).getByRole('button', { name: '确认创建', exact: true }).click();
  await expect(page).toHaveURL(/\/wiki\/index$/);
  await expect(tab(page).getByText('这个世界还没有 Wiki 条目。')).toBeVisible();
});

test('a blueprint save adopts the revision and inputs from the same read-back', async ({ page, request }) => {
  const world = await seedWorld(request, '并发蓝图');
  await page.goto(pageFor(world, 'create', 'draft'));
  const name = tab(page).getByRole('textbox', { name: '世界名称' });
  const notes = tab(page).getByRole('textbox', { name: '世界设定' });
  await expect(name).toHaveValue('并发蓝图');
  const readBack = gate();
  const posted = page.waitForResponse(response => response.url().endsWith('/api/core/commands') && response.ok());
  await page.route('**/worlds/' + world + '/entries/' + world, async route => { await readBack.wait; await route.continue(); });
  try {
    await notes.fill('窗口甲先保存');
    await tab(page).getByRole('button', { name: '保存蓝图' }).click();
    await posted;
    const latest = await state(request);
    const root = latest.objects.find(object => object.id === world)!;
    await commit(request, editWorld(latest, root, '', '窗口乙随后保存', false, true, false));
  } finally { readBack.release(); }
  await expect(notes).toHaveValue('窗口乙随后保存');
  await name.fill('另取世界名称');
  await tab(page).getByRole('button', { name: '保存蓝图' }).click();
  await expect(tab(page).getByText('世界已保存', { exact: true })).toBeVisible();
  const final = await state(request);
  const body = bodyRefs(final, final.objects.find(object => object.id === world)!)[0]!;
  expect(resourceText(final, body.resource, body.version)).toBe('窗口乙随后保存');
});

test('a blueprint can change its name while retaining an unsupported original body', async ({ page, request }) => {
  const world = await seedWorld(request, '二进制世界');
  const previous = await state(request);
  const root = previous.objects.find(object => object.id === world)!;
  const body = bodyRefs(previous, root)[0]!;
  const file = crypto.randomUUID(), original = Buffer.from([0xff]).toString('base64');
  await commit(request, command(previous, world, [
    { type: 'resource.put', id: file, worldId: world, path: '资料/原始二进制.bin', mime: 'application/octet-stream', content: original },
    { type: 'object.update', id: world, set: { [body.fieldId]: [{ resource: file, version: 1 }] } },
  ]));
  await page.goto(pageFor(world, 'create', 'draft'));
  const name = tab(page).getByRole('textbox', { name: '世界名称' });
  await expect(name).toHaveValue('二进制世界');
  await expect(tab(page).getByRole('textbox', { name: '世界设定' })).toHaveAttribute('readonly', '');
  await name.fill('仍能改名的世界');
  await tab(page).getByRole('button', { name: '保存蓝图' }).click();
  await expect(tab(page).getByText('世界已保存', { exact: true })).toBeVisible();
  const latest = await state(request);
  expect(latest.objects.find(object => object.id === world)?.fields[body.fieldId]).toEqual([{ resource: file, version: 1 }]);
  expect(latest.resourceVersions.find(version => version.id === file)?.content).toBe(original);
});

test('a blueprint rename retains the local text skipped while its body was binary', async ({ page, request }) => {
  const world = await seedWorld(request, '重读蓝图世界');
  const before = await state(request);
  const body = bodyRefs(before, before.objects.find(object => object.id === world)!)[0]!;
  await page.goto(pageFor(world, 'create', 'draft'));
  const name = tab(page).getByRole('textbox', { name: '世界名称' });
  const notes = tab(page).getByRole('textbox', { name: '世界设定' });
  const save = tab(page).getByRole('button', { name: '保存蓝图' });
  await notes.fill('还没提交的本地灵感');
  const file = crypto.randomUUID();
  await commit(request, command(before, world, [
    { type: 'resource.put', id: file, worldId: world, path: '资料/并发原件.bin', mime: 'application/octet-stream', content: '/w==' },
    { type: 'object.update', id: world, set: { [body.fieldId]: [{ resource: file, version: 1 }] } },
  ]));
  await save.click();
  await tab(page).getByRole('button', { name: '读取最新版本，保留我的输入' }).click();
  await expect(notes).toHaveAttribute('readonly', '');
  const readBack = gate();
  await page.route('**/worlds/' + world + '/entries/' + world, async route => { await readBack.wait; await route.continue(); });
  try {
    const posted = page.waitForResponse(response => response.url().endsWith('/api/core/commands') && response.ok());
    await name.fill('只另取名称');
    await save.click();
    await posted;
    await commit(request, command(await state(request), world, [
      { type: 'object.update', id: world, set: { [body.fieldId]: [{ resource: body.resource, version: body.version }] } },
    ]));
  } finally { readBack.release(); }
  await expect(notes).toBeEditable();
  await expect(notes).toHaveValue('还没提交的本地灵感');
  await expect(tab(page).getByText('尚未提交的灵感描述仍保留。', { exact: false })).toBeVisible();
});

test('editing a Wiki atomically saves title, Markdown and a field, and retry reuses the original command', async ({ page, request }) => {
  const world = await seedWorld(request, '灯塔档案');
  const entry = await seedEntry(request, world, '旧名称');
  const faction = crypto.randomUUID();
  await commit(request, command(await state(request), world, [{ type: 'definition.put', definition: { id: faction, scope: world, name: '阵营', type: 'text', marks: [], constraints: {} } }]));
  await page.goto(pageFor(world, 'wiki', entry));
  await editEntry(page);
  await expect(tab(page).getByRole('heading', { name: '编辑条目' })).toBeFocused();
  await tab(page).getByRole('button', { name: '正文源码', exact: true }).click();
  await tab(page).getByRole('textbox', { name: '条目Markdown源码' }).fill('正文最后一字是亮');
  await tab(page).getByRole('textbox', { name: '名称 第1项' }).fill('新名称');
  await tab(page).getByRole('combobox', { name: '附加已有字段' }).selectOption(faction);
  await tab(page).getByRole('button', { name: '附加字段', exact: true }).click();
  await tab(page).getByRole('group', { name: /阵营/ }).getByRole('button', { name: '添加值' }).click();
  await tab(page).getByRole('textbox', { name: '阵营 第1项' }).fill('巡值组');
  const attempts: string[] = [];
  await page.route('**/api/core/commands', async route => {
    const payload = route.request().postData()!;
    attempts.push(payload);
    if (attempts.length === 1) { expect((await route.fetch()).ok()).toBe(true); await route.abort(); }
    else await route.continue();
  });
  await page.getByRole('button', { name: '保存条目' }).click();
  await expect(tab(page).getByRole('alert')).toContainText('保存结果待核对');
  await page.getByRole('button', { name: '核对并重试原保存' }).click();
  await expect(tab(page).getByText('条目已保存，正文和字段一起生效')).toBeVisible();
  await expect(page.getByRole('button', { name: '编辑条目' })).toBeFocused();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toBe(attempts[0]);
  await page.reload();
  await expect(tab(page).getByRole('heading', { name: '新名称' })).toBeVisible();
  await expect(tab(page).getByRole('heading', { name: '新名称' })).toHaveCSS('font-size', '34px');
  await expect(tab(page).locator('.wiki-columns > .rich-text')).toHaveCSS('font-size', '17px');
  await expect(tab(page).getByRole('tab', { name: '正文' })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(tab(page).getByText('正文最后一字是亮')).toBeVisible();
  await tab(page).getByRole('tab', { name: '字段' }).click();
  await expect(tab(page).getByText('巡值组', { exact: true })).toBeVisible();
  await tab(page).getByRole('tab', { name: '关系' }).click();
  await tab(page).getByRole('link', { name: '查看修改历史' }).click();
  const records = tab(page).getByRole('button', { name: '查看变更' });
  await expect(records).toHaveCount(2);
  await records.first().click();
  await expect(tab(page).getByText('正文最后一字是亮', { exact: true })).toBeVisible();
});

test('edits from two windows preserve the second draft on a version conflict', async ({ page, browser, baseURL, request }) => {
  const world = await seedWorld(request, '并行编辑世界');
  const entry = await seedEntry(request, world, '同一篇条目');
  const address = pageFor(world, 'wiki', entry);
  const context = await browser.newContext({ baseURL });
  try {
    const other = await context.newPage();
    for (const [view, value] of [[page, '第一份'], [other, '第二份未提交']] as const) {
      await view.goto(address);
      await editEntry(view);
      await tab(view).getByRole('button', { name: '正文源码', exact: true }).click();
      await tab(view).getByRole('textbox', { name: '条目Markdown源码' }).fill(value);
    }
    await page.getByRole('button', { name: '保存条目' }).click();
    await expect(tab(page).getByText('条目已保存，正文和字段一起生效')).toBeVisible();
    await other.getByRole('button', { name: '保存条目' }).click();
    await expect(tab(other).getByRole('alert')).toContainText('资料已改变');
    await expect(tab(other).getByRole('textbox', { name: '条目Markdown源码' })).toHaveValue('第二份未提交');
  } finally { await context.close(); }
});

test('multiple directory positions point to the same Wiki and search returns just one item', async ({ page, request }) => {
  const world = await seedWorld(request, '目录验收世界');
  const person = await seedEntry(request, world, '艾琳');
  const first = await seedEntry(request, world, '人物', true);
  const second = await seedEntry(request, world, '法师协会', true);
  await page.goto(pageFor(world, 'wiki', person));
  await tab(page).getByRole('tab', { name: '关系' }).click();
  await tab(page).locator('summary').filter({ hasText: '目录位置' }).click();
  for (const location of [first, second]) {
    await tab(page).getByRole('combobox', { name: '添加到' }).selectOption(location);
    await tab(page).getByRole('button', { name: '添加位置' }).click();
    await expect(tab(page).getByText('已添加位置，条目身份保持不变。')).toBeVisible();
    await expect(tab(page).getByRole('combobox', { name: '已有位置' }).locator('option[value="' + location + '"]')).toHaveCount(1);
  }
  const directory = page.getByRole('complementary', { name: '功能目录' });
  await expect(directory.getByRole('link', { name: '艾琳', exact: true })).toHaveCount(2);
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '搜索世界' });
  await dialog.getByRole('textbox', { name: '搜索条目和资料' }).fill('艾琳');
  await dialog.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(dialog.getByRole('button', { name: /艾琳/ })).toHaveCount(1);
  await dialog.getByRole('button', { name: /艾琳/ }).click();
  await tab(page).getByRole('combobox', { name: '已有位置' }).selectOption(first);
  await tab(page).getByRole('button', { name: '移除此位置' }).click();
  await expect(directory.getByRole('link', { name: '艾琳', exact: true })).toHaveCount(1);
  await expect(tab(page).getByRole('heading', { name: '艾琳', exact: true })).toBeVisible();
});

test('exact field search keeps saved leading and trailing spaces', async ({ page, request }) => {
  const world = await seedWorld(request, '精确搜索世界');
  const entry = await seedEntry(request, world, '保留空格的条目');
  const field = crypto.randomUUID(), value = '  夜间  ';
  await commit(request, command(await state(request), world, [
    { type: 'definition.put', definition: { id: field, scope: world, name: '班次', type: 'choice', marks: [], constraints: { options: [value] } } },
    { type: 'object.update', id: entry, set: { [field]: [value] } },
  ]));
  await page.goto(pageFor(world, 'wiki', entry));
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '搜索世界' });
  await dialog.getByRole('combobox', { name: '按字段精确查找' }).click();
  await page.getByRole('option', { name: '班次' }).click();
  await dialog.getByRole('textbox', { name: '搜索条目和资料' }).fill(value);
  await dialog.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(dialog.getByRole('button', { name: /保留空格的条目/ })).toBeVisible();
});

test('same-named files stay within their worlds, quoted text records its source and originals download', async ({ page, request }) => {
  const worlds = [await seedWorld(request, '原件甲'), await seedWorld(request, '原件乙')];
  for (const [index, id] of worlds.entries()) {
    await page.goto(pageFor(id, 'space', 'files'));
    await tab(page).getByLabel('上传资料文件').setInputFiles({ name: '笔记.txt', mimeType: 'text/plain', buffer: Buffer.from(index ? '乙世界资料' : '甲世界资料') });
    await tab(page).getByRole('button', { name: '保存资料' }).click();
    await expect(tab(page).getByText('原件已保存到此世界。')).toBeVisible();
    await tab(page).getByRole('link', { name: '笔记.txt' }).click();
    await expect(tab(page).getByText(index ? '乙世界资料' : '甲世界资料', { exact: true })).toBeVisible();
  }
  const original = tab(page).locator('pre.wiki-source-preview');
  await original.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await original.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '引用所选原文' }).click();
  const quotes = page.getByRole('list', { name: '已引用的资料' });
  await expect(quotes).toContainText('乙世界资料');
  await expect(quotes).toContainText('v1');
  await quotes.getByRole('button', { name: /笔记\.txt · v1/ }).click();
  await expect(page).toHaveURL(/\/v1-0-5$/);
  await expect(tab(page).locator('pre mark')).toHaveText('乙世界资料');
  await quotes.getByRole('button', { name: /移除.*的引用/ }).click();
  await expect(quotes).toHaveCount(0);
  const downloaded = page.waitForEvent('download');
  await tab(page).getByRole('button', { name: '下载原件' }).click();
  expect(await readFile((await (await downloaded).path())!, 'utf8')).toBe('乙世界资料');
  await tab(page).getByLabel('文件目标路径').fill('归档/副本.txt');
  await tab(page).getByRole('button', { name: '复制文件' }).click();
  await expect(tab(page).getByText('副本已保存，原件仍保留。')).toBeVisible();
  await tab(page).getByLabel('文件目标路径').fill('归档/改名.txt');
  await tab(page).getByRole('button', { name: '移动或改名' }).click();
  await expect(tab(page).getByRole('heading', { name: '改名.txt' })).toBeVisible();
  await expect(tab(page).locator('.reading-kicker')).toContainText('归档');
  await tab(page).getByRole('combobox', { name: '资料内容版本' }).click();
  await page.getByRole('option', { name: '版本 1', exact: true }).click();
  await expect(tab(page).getByText('乙世界资料', { exact: true })).toBeVisible();
});

test('switching Markdown versions waits for the selected body before allowing editing', async ({ page, request }) => {
  const world = await seedWorld(request, '多正文世界');
  const id = await seedEntry(request, world, '多正文条目');
  const before = await state(request);
  const object = before.objects.find(row => row.id === id)!;
  const first = bodyRefs(before, object)[0]!;
  const second = crypto.randomUUID();
  await commit(request, command(before, world, [
    { type: 'resource.put', id: second, worldId: world, path: 'wiki/second.md', mime: 'text/markdown', content: encodeText('第二篇已有内容'), space: false },
    { type: 'object.update', id, set: { [first.fieldId]: [{ resource: first.resource, version: first.version }, { resource: second, version: 1 }] } },
  ]));
  let release = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/files/' + second + '/versions/1', async route => { await wait; await route.continue(); });
  try {
    await page.goto(pageFor(world, 'wiki', id));
    await editEntry(page);
    await tab(page).getByRole('button', { name: '正文源码', exact: true }).click();
    await tab(page).getByRole('textbox', { name: '条目Markdown源码' }).fill('第一篇草案');
    await tab(page).getByLabel('选择正文资源').selectOption(first.fieldId + ':' + second + ':1');
    await expect(tab(page).getByRole('textbox', { name: '条目Markdown源码' })).toHaveCount(0);
    await expect(tab(page).getByRole('button', { name: '正文源码', exact: true })).toBeDisabled();
  } finally { release(); }
  await expect(tab(page).getByText('第二篇已有内容')).toBeVisible();
  await tab(page).getByRole('button', { name: '正文源码', exact: true }).click();
  await expect(tab(page).getByRole('textbox', { name: '条目Markdown源码' })).toHaveValue('第二篇已有内容');
  await page.getByRole('button', { name: '保存条目' }).click();
  await expect(tab(page).getByText('条目已保存，正文和字段一起生效')).toBeVisible();
});

test('Wiki links load and pin real previews, while switching tabs retains edits', async ({ page, request }) => {
  const world = await seedWorld(request, '固定预览世界');
  const first = await seedEntry(request, world, '城门');
  const second = await seedEntry(request, world, '星窗');
  for (const [id, text] of [[first, '[[LINK|查看星窗]]'.replace('LINK', second)], [second, '第二篇的实际预览文字']] as const) {
    const before = await state(request);
    const object = before.objects.find(row => row.id === id)!;
    const body = bodyRefs(before, object)[0]!;
    await commit(request, saveBody(before, object, text, body.fieldId, body.resource));
  }
  await page.goto(pageFor(world, 'wiki', first));
  await tab(page).getByRole('button', { name: '查看星窗' }).hover();
  const hover = page.getByRole('complementary', { name: '条目悬停预览' });
  await expect(hover.getByText('第二篇的实际预览文字')).toBeVisible();
  await hover.getByRole('button', { name: '固定预览' }).click();
  const pinned = page.getByRole('complementary', { name: '固定预览星窗' });
  await expect(pinned.getByText('第二篇的实际预览文字')).toBeVisible();
  await editEntry(page);
  await tab(page).getByRole('button', { name: '正文源码', exact: true }).click();
  await tab(page).getByRole('textbox', { name: '条目Markdown源码' }).fill('未提交的城门内容');
  await page.getByRole('complementary', { name: '功能目录' }).getByRole('link', { name: '星窗', exact: true }).click();
  await expect(tab(page).getByRole('heading', { name: '星窗', exact: true })).toBeVisible();
  await expect(pinned).toBeVisible();
  await page.goBack();
  await expect(tab(page).getByRole('textbox', { name: '条目Markdown源码' })).toHaveValue('未提交的城门内容');
});

test('Wiki links resolve when the directory arrives after the entry without resetting a draft', async ({ page, request }) => {
  const world = await seedWorld(request, '延迟目录世界');
  const source = await seedEntry(request, world, '初始房间');
  const target = await seedEntry(request, world, '下一扇门');
  const before = await state(request);
  const object = before.objects.find(row => row.id === source)!;
  const body = bodyRefs(before, object)[0]!;
  const markdown = `[[${target}|前往下一扇门]]`;
  await commit(request, saveBody(before, object, markdown, body.fieldId, body.resource));
  const directory = gate();
  await page.route('**/worlds/' + world + '/directory', async route => { await directory.wait; await route.continue(); });
  try {
    await page.goto(pageFor(world, 'wiki', source));
    await expect(tab(page).getByText('前往下一扇门（缺失）')).toBeVisible();
    await editEntry(page);
    await tab(page).getByRole('button', { name: '正文源码', exact: true }).click();
    await tab(page).getByRole('textbox', { name: '条目Markdown源码' }).fill(markdown + '\n继续保留草稿');
  } finally { directory.release(); }
  await expect(page.getByRole('complementary', { name: '功能目录' }).getByRole('link', { name: '下一扇门' })).toBeVisible();
  await expect(tab(page).getByRole('textbox', { name: '条目Markdown源码' })).toHaveValue(markdown + '\n继续保留草稿');
  await tab(page).getByRole('button', { name: '阅读正文', exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await tab(page).getByRole('button', { name: '前往下一扇门' }).click();
  await expect(tab(page).getByRole('heading', { name: '下一扇门' })).toBeVisible();
});

test('Wiki can attach an older version of a previously unreferenced resource', async ({ page, request }) => {
  const world = await seedWorld(request, '资料版本世界');
  const id = await seedEntry(request, world, '资料条目');
  const field = crypto.randomUUID(), file = crypto.randomUUID();
  const resource = { type: 'resource.put' as const, id: file, worldId: world, path: '资料/版本.md', mime: 'text/markdown' };
  const candidates=[file,...Array.from({length:52},()=>crypto.randomUUID())].sort();
  const late=candidates.at(-1)!;
  resource.id=late;
  await commit(request, command(await state(request), world, [
    ...candidates.slice(0,-1).map((id,i)=>({...resource,id,path:'资料/背景'+i+'.md',content:'YQ=='})),
    { type: 'definition.put', definition: { id: field, scope: world, name: '相关资料', type: 'resource', marks: [], constraints: {} } },
    { ...resource, content: encodeText('旧版资料') },
  ]));
  await commit(request, command(await state(request), world, [{ ...resource, content: encodeText('新版资料') }]));
  await page.goto(pageFor(world, 'wiki', id));
  await editEntry(page);
  await tab(page).getByRole('combobox', { name: '附加已有字段' }).selectOption(field);
  await tab(page).getByRole('button', { name: '附加字段', exact: true }).click();
  await tab(page).getByRole('group', { name: /相关资料/ }).getByRole('button', { name: '添加值' }).click();
  const more=tab(page).getByRole('button',{name:'加载更多资源'});
  await more.focus();
  await more.press('Enter');
  const versions = page.waitForResponse(response => response.url().endsWith('/files/' + late + '/versions') && response.ok());
  await tab(page).getByLabel('相关资料 第1项资源').selectOption(late);
  await versions;
  await tab(page).getByLabel('相关资料 第1项版本').selectOption('1');
  await page.getByRole('button', { name: '保存条目' }).click();
  await expect(tab(page).getByText('条目已保存，正文和字段一起生效')).toBeVisible();
  expect((await state(request)).objects.find(object => object.id === id)?.fields[field]).toEqual([{ resource: late, version: 1 }]);
});

test('emptying the body mark still leaves the old cross-world body available in history', async ({ page, request }) => {
  const owner = await seedWorld(request, '正文资料世界');
  const world = await seedWorld(request, '历史归档世界');
  const id = await seedEntry(request, world, '被归档条目');
  const file = crypto.randomUUID(), binary = crypto.randomUUID();
  await commit(request, command(await state(request), owner, [{
    type: 'resource.put', id: file, worldId: owner, path: '资料/跨世界旧稿.md',
    mime: 'text/markdown', content: encodeText('这是跨世界旧稿的原文'),
  }, {
    type: 'resource.put', id: binary, worldId: owner, path: '资料/不支持的原件.bin',
    mime: 'application/octet-stream', content: Buffer.from([0xff]).toString('base64'),
  }]));
  const initial = await state(request);
  const body = bodyRefs(initial, initial.objects.find(object => object.id === id)!)[0]!;
  const { version: _, ...definition } = initial.definitions.find(item => item.id === body.fieldId)!;
  await commit(request, command(initial, world, [
    { type: 'object.update', id, set: { [body.fieldId]: [{ resource: file, version: 1 }, { resource: binary, version: 1 }] } },
  ]));
  await commit(request, command(await state(request), world, [
    { type: 'definition.put', definition: { ...definition, marks: [] } },
    { type: 'object.update', id, set: { [body.fieldId]: [{ resource: body.resource, version: body.version }] } },
  ]));
  const original = '/api/core/worlds/' + owner + '/files/' + file + '/versions/1';
  const reads: string[] = [];
  page.on('request', request => { if (request.url().includes('/versions/')) reads.push(new URL(request.url()).pathname); });
  await page.goto(pageFor(world, 'history', id));
  const versions = tab(page).getByRole('button', { name: '查看变更' });
  await expect(versions).toHaveCount(3);
  expect(reads).toEqual([]);
  await versions.first().click();
  await expect(tab(page).getByText('这是跨世界旧稿的原文', { exact: true })).toBeVisible();
  await expect(tab(page).getByText('这份历史正文无法解码为文字。')).toBeVisible();
  expect(reads).toEqual(expect.arrayContaining([original, '/api/core/worlds/' + owner + '/files/' + binary + '/versions/1']));
  expect(reads).toHaveLength(2);
});

test('real Wiki deep-links and narrow drawers keep the current world and item', async ({ page, request }) => {
  const world = await seedWorld(request, '窄屏世界');
  const entry = await seedEntry(request, world, '山门');
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto('/#wiki/' + world + '/' + entry);
  await expect(tab(page).getByRole('heading', { name: '山门' })).toBeVisible();
  await page.getByRole('button', { name: '打开Wiki 目录' }).click();
  await expect(page.getByRole('dialog', { name: 'Wiki 目录' }).getByRole('link', { name: '山门' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '展开导航' }).click();
  await page.getByRole('dialog', { name: '工作台导航' }).getByRole('link', { name: '主页' }).click();
  await expect(tab(page).getByRole('heading', { name: '窄屏世界' })).toBeVisible();
  await page.goBack();
  await expect(tab(page).getByRole('heading', { name: '山门' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('Wiki quotes the second formatted name and the exact wiki link label without sending', async ({ page, request }) => {
  const world = await seedWorld(request, '战争史');
  const id = await seedEntry(request, world, '第一次魔法战争');
  const current = await state(request);
  const source = '伊莱恩在城外。**伊莱恩**入队。[[missing|伊莱恩]]。';
  const entry = current.objects.find(o => o.id === id)!;
  const ref = bodyRefs(current, entry)[0]!;
  await commit(request, saveBody(current, entry, source, ref.fieldId, ref.resource));
  await page.goto(pageFor(world, 'wiki', id));
  const body = tab(page).getByRole('region', { name: '条目正文' });
  for (const [selector, start] of [['strong', source.indexOf('伊莱恩', 1)], ['.wiki-missing-link', source.lastIndexOf('伊莱恩')]] as const) {
    const name = body.locator(selector).getByText('伊莱恩', { exact: true });
    await name.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 350, clientY: 350 }));
    });
    await page.getByRole('menuitem', { name: '引用所选原文' }).press('Enter');
    const quotes = page.getByRole('list', { name: '已引用的资料' });
    await expect(quotes).toContainText('选段 ' + (start + 1) + '–' + (start + 3));
    await quotes.getByRole('button', { name: /移除.*的引用/ }).click();
    await expect(quotes).toHaveCount(0);
  }
});
