import { expect, test, type APIRequestContext } from '@playwright/test';
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { command } from '../../../client/wiki.ts';
import { commit, editEntry, pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';

test('Wiki, fields, relation and uploaded file versions survive an API restart', async ({ page, request }) => {
  const data = await mkdtemp(path.join(tmpdir(), 'worldforge-restart-'));
  const fixture = 'tests/browser/fixtures/start-formal-api.mjs';
  const origin = 'http://127.0.0.1:4324';
  const launch = () => fork(fixture, [], { env: {
    ...process.env, WORLDFORGE_API_PORT: '4324', WORLDFORGE_DATA_DIR: data, WORLDFORGE_FRONTEND_ORIGINS: 'http://127.0.0.1:4321',
  } });
  const stop = async (child: ReturnType<typeof launch>) => {
    if (child.exitCode !== null) return;
    const done = once(child, 'exit');
    child.send({ type: 'shutdown' });
    await done;
  };
  let server = launch();
  const remote = {
    get: (url: string) => request.get(origin + url),
    post: (url: string, options: Parameters<APIRequestContext['post']>[1]) => request.post(origin + url, options),
  } as APIRequestContext;
  const ready = async () => { await expect.poll(() => remote.get('/api/health').then(res => res.ok(), () => false)).toBe(true); };
  await page.route('**/api/**', async route => {
    const parsed = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: origin + parsed.pathname + parsed.search }) });
  });
  try {
    await ready();
    const world = await seedWorld(remote, '持久化世界');
    const entry = await seedEntry(remote, world, '可编辑 Wiki');
    const target = await seedEntry(remote, world, '关联目标');
    const field = crypto.randomUUID();
    await commit(remote, command(await state(remote), world, [{ type: 'definition.put', definition: {
      id: field, scope: world, name: '验收字段', type: 'text', marks: [], constraints: {},
    } }]));
    await page.goto(pageFor(world, 'wiki', entry));
    await editEntry(page);
    await tab(page).getByRole('button', { name: '正文源码' }).click();
    const source = tab(page).getByRole('textbox', { name: '条目Markdown源码' });
    await source.fill('保存后重启仍能读取');
    await tab(page).getByRole('combobox', { name: '附加已有字段' }).selectOption(field);
    await tab(page).getByRole('button', { name: '附加字段', exact: true }).click();
    await tab(page).getByRole('group', { name: /验收字段/ }).getByRole('button', { name: '添加值' }).click();
    await tab(page).getByRole('textbox', { name: '验收字段 第1项' }).fill('持久化字段值');
    await page.route('**/api/core/commands', route => route.abort());
    await page.getByRole('button', { name: '保存条目' }).click();
    await expect(tab(page).getByRole('alert')).toContainText('输入');
    await expect(source).toHaveValue('保存后重启仍能读取');
    await page.unroute('**/api/core/commands');
    await page.getByRole('button', { name: '核对并重试原保存' }).click();
    await expect(tab(page).getByText('条目已保存，正文和字段一起生效')).toBeVisible();
    await expect(tab(page).getByText('保存后重启仍能读取')).toBeVisible();
    await tab(page).getByRole('tab', { name: '关系' }).click();
    await tab(page).getByText('添加关系', { exact: true }).click();
    await tab(page).getByLabel('关系名称').fill('同行');
    await tab(page).getByLabel('关系目标').selectOption(target);
    await tab(page).getByRole('button', { name: '保存关系' }).click();
    await expect.poll(async () => (await state(remote)).objects.filter(object => object.fields['sys.kind']?.[0] === 'relation').length).toBe(1);
    await page.goto(pageFor(world, 'space', 'files'));
    await page.getByLabel('上传资料文件').setInputFiles({ name: '验收.md', mimeType: 'text/markdown', buffer: Buffer.from('资料第一版') });
    await page.getByRole('button', { name: '保存资料' }).click();
    await tab(page).getByRole('link', { name: '验收.md' }).click();
    await expect(tab(page).getByText('资料第一版')).toBeVisible();
    await tab(page).getByLabel('选择新版本').setInputFiles({ name: '第二版.md', mimeType: 'text/markdown', buffer: Buffer.from('资料第二版') });
    await tab(page).getByRole('button', { name: '上传新版本' }).click();
    await expect(tab(page).getByText('资料第二版')).toBeVisible();
    await stop(server);
    server = launch();
    await ready();
    await page.reload();
    await expect(tab(page).getByText('资料第二版')).toBeVisible();
    await tab(page).getByRole('combobox', { name: '资料内容版本' }).click();
    await page.getByRole('option', { name: '版本 1', exact: true }).click();
    await expect(tab(page).getByText('资料第一版')).toBeVisible();
    await page.goto(pageFor(world, 'wiki', entry));
    await expect(tab(page).getByText('保存后重启仍能读取')).toBeVisible();
    await tab(page).getByRole('tab', { name: '字段' }).click();
    await expect(tab(page).getByText('持久化字段值')).toBeVisible();
    const relation = (await state(remote)).objects.find(object => object.fields['sys.kind']?.[0] === 'relation');
    expect(relation).toBeDefined();
    expect(Object.values(relation!.fields).flat()).toContainEqual({ ref: target });
  } finally {
    await stop(server);
    await rm(data, { recursive: true, force: true });
  }
});
