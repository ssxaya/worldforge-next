import { expect, test } from '@playwright/test';
import type { CollaborationView } from '../../../contracts/collaboration.ts';
import { pageFor, seedEntry, seedWorld } from './workbench-fixtures.ts';

test('the accepted settings and task surfaces use real permission and protection state', async ({ page, request }) => {
  const world = await seedWorld(request, '设置验收');
  const entry = await seedEntry(request, world, '受保护条目');
  await page.goto(pageFor(world, 'settings', 'collaboration'));
  await page.getByLabel('新协作会话名称').fill('权限验收会话');
  await page.getByRole('button', { name: '新建协作会话' }).click();
  await page.getByRole('combobox', { name: '协作操作权限' }).click();
  await page.getByRole('option', { name: '禁止操作', exact: true }).click();
  await page.getByRole('button', { name: '保存协作设置' }).click();
  await expect(page.getByText('协作设置已保存。')).toBeVisible();
  const read = async () => await (await request.get('/api/agent/state')).json() as CollaborationView;
  const session = (await read()).sessions.find(item => item.name === '权限验收会话')!;
  expect(Object.values(session.policy.permissions).every(value => value === 'deny')).toBe(true);
  await page.getByRole('navigation', { name: '设置' }).getByRole('link', { name: '内容保护' }).click();
  await page.getByRole('combobox', { name: '保护内容' }).click();
  await page.getByRole('option', { name: '受保护条目' }).click();
  await page.getByRole('button', { name: '保护所选内容' }).click();
  await expect(page.getByText('内容保护已保存。')).toBeVisible();
  expect((await read()).protections.find(item => item.target.id === entry)?.enabled).toBe(true);
  await page.reload();
  await page.getByRole('button', { name: '取消保护' }).click();
  await expect.poll(async () => (await read()).protections.find(item => item.target.id === entry)?.enabled).toBe(false);
  await page.getByRole('link', { name: '任务', exact: true }).click();
  await expect(page.getByRole('heading', { name: '任务', exact: true })).toBeVisible();
});
