import { expect, test } from '@playwright/test';
import { encodeText, newWorld } from '../../../client/wiki.ts';
import { commit, pageFor, state } from './workbench-fixtures.ts';
import type { AgentAction } from '../../../contracts/collaboration.ts';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/agent/model', route => route.fulfill({ json: {
    provider: 'custom', baseUrl: 'http://127.0.0.1', configured: true, revision: 1, model: 'input-test', usesApiKey: false,
  } }));
});

test('ordinary chat keeps text and references through composition, unmount and a failed send', async ({ page, request }) => {
  const world = newWorld(await state(request), '沿海档案', '', {
    name: '渔港.txt', mime: 'text/plain', content: encodeText('灯塔最初由港务署修建。'),
  }, 'created');
  await commit(request, world.command);
  const attempts: Extract<AgentAction, { type: 'task.world-agent' }>[] = [];
  await page.route('**/api/agent/actions', async route => {
    const action = route.request().postDataJSON();
    if (action.type === 'session.create') return route.continue();
    expect(action.type).toBe('task.world-agent');
    attempts.push(action);
    if (attempts.length === 1) return route.abort();
    return route.fulfill({ json: await (await request.get('/api/agent/state')).json() });
  });
  await page.goto(pageFor(world.worldId, 'space', 'files'));
  const open = page.getByRole('button', { name: 'AI', exact: true });
  await open.click();
  const dock = page.locator('.assistant-dock');
  const input = dock.getByLabel('向 AI 提问');
  await dock.getByRole('button', { name: '引用文件' }).click();
  await page.getByRole('dialog', { name: '添加' }).getByRole('button', { name: '空间' }).click();
  await page.getByRole('checkbox', { name: /渔港.txt/ }).check();
  await page.keyboard.press('Escape');
  await input.fill('潮塔');
  await input.dispatchEvent('compositionstart');
  await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, keyCode: 229 });
  await input.dispatchEvent('compositionend', { data: '塔' });
  await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229 });
  await input.press('Control+Enter');
  await expect(input).toHaveValue('潮塔\n');
  await input.fill('潮汐和钟塔');
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 3));
  await input.press('Control+Enter');
  await input.pressSequentially('A');
  await expect(input).toHaveValue('潮汐\nA钟塔');
  await input.fill('塔'.repeat(4000));
  await input.press('Control+Enter');
  await expect(input).toHaveValue('塔'.repeat(4000));
  await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', repeat: true });
  const text = '沿海航线、港口和灯塔。\n'.repeat(80) + '谁修建了这座灯塔？';
  await input.fill(text);
  await expect(input).toBeFocused();
  expect(await input.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await dock.getByRole('button', { name: '浮动 AI 面板' }).click();
  await expect(input).toHaveValue(text);
  await dock.getByRole('button', { name: '收起 AI' }).click();
  await open.click();
  await expect(input).toHaveValue(text);
  await expect(dock.getByRole('list', { name: '已引用的资料' })).toContainText('渔港.txt');
  expect(attempts).toHaveLength(0);
  await input.press('Enter');
  const retry = dock.getByRole('button', { name: '重试原发送' });
  await expect(retry).toBeEnabled();
  await expect(input).toBeDisabled();
  await expect(input).toHaveValue(text);
  await dock.getByRole('button', { name: '收起 AI' }).click();
  await open.click();
  await retry.click();
  await expect(input).toHaveValue('');
  await expect(dock.getByRole('list', { name: '已引用的资料' })).toHaveCount(0);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[0]!.request.prompt).toBe(text);
  expect(attempts[0]!.request.sources).toHaveLength(1);
});

test('cancelling first draft confirmation preserves the message and restores focus', async ({ page, request }) => {
  const draft = newWorld(await state(request), '草案输入', '灯塔');
  await commit(request, draft.command);
  await page.setViewportSize({ width: 320, height: 760 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(pageFor(draft.worldId, 'create', 'draft'));
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  const input = page.getByLabel('向 AI 提问');
  await input.fill('还不确定塔的年代');
  await input.press('Enter');
  const dialog = page.getByRole('dialog', { name: '开始世界共创' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('还不确定塔的年代');
});
