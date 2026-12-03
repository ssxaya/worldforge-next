import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { command, newObject, newWorld } from '../../../client/wiki.ts';
import type { WorkspaceState } from '../../../contracts/workspace.ts';

export const pageFor = (worldId: string, area: string, item: string) => '/#world/' + worldId + '/' + area + '/' + item;
export async function state(request: APIRequestContext): Promise<WorkspaceState> {
  const response = await request.get('/api/core/snapshot');
  expect(response.ok()).toBe(true);
  return (await response.json()).state as WorkspaceState;
}
export async function commit(request: APIRequestContext, prepared: ReturnType<typeof command>) {
  const response = await request.post('/api/core/commands', { data: prepared });
  expect(response.status(), await response.text()).toBe(200);
}
export async function seedWorld(request: APIRequestContext, name: string) {
  const fresh = newWorld(await state(request), name, '', undefined, 'created');
  await commit(request, fresh.command);
  return fresh.worldId;
}
export async function seedEntry(request: APIRequestContext, worldId: string, name: string, folder = false) {
  const fresh = newObject(await state(request), worldId, name, 'entry', [], [], folder);
  await commit(request, fresh.command);
  return fresh.id;
}
export const tab = (page: Page) => page.locator('.live-tab').filter({ visible: true });
export const editEntry = (page: Page) => page.getByRole('button', { name: '编辑条目', exact: true }).click();
