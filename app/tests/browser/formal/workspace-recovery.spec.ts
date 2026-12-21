import { expect, test, type APIRequestContext } from '@playwright/test';
import { command } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';
import type { CollaborationView } from '../../../contracts/collaboration.ts';

async function fogHarbor(request: APIRequestContext) {
  const worldId = await seedWorld(request, '雾港');
  const id = await seedEntry(request, worldId, '钟楼');
  const person = crypto.randomUUID(), history = crypto.randomUUID(), hours = crypto.randomUUID();
  await commit(request, command(await state(request), worldId, [
    ...[person, history, hours].map((field, index) => ({ type: 'definition.put' as const, definition: {
      id: field, scope: worldId, type: 'text' as const, name: ['守门人', '历史', '开放时间'][index]!, marks: [], constraints: {},
    } })),
    { type: 'object.update', id, set: { [person]: ['陆原'], [history]: ['旧记'], [hours]: ['日出'] } },
  ]));
  const act = async (data: unknown) => {
    const response = await request.post('/api/agent/actions', { data });
    expect(response.ok(), await response.text()).toBe(true);
  };
  async function change(set: Record<string, string[]>, reads: boolean, concurrent?: Record<string, string[]>) {
    const sessionId = crypto.randomUUID(), taskId = crypto.randomUUID();
    await act({ type: 'session.create', id: sessionId, name: reads ? '引用守门人' : '校对钟楼' });
    await act({ type: 'policy.update', expectedVersion: 0, sessionId, policy: { configured: true, initiative: 'suggest',
      contribution: 'expand', permissions: { create: 'allow', read: 'allow', modify: 'allow', delete: 'allow', save: 'allow', apply: 'allow' } } });
    const change = command(await state(request), worldId, [{ type: 'object.update', id, set }]);
    if (concurrent) await commit(request, command(await state(request), worldId, [{ type: 'object.update', id, set: concurrent }]));
    await act({ type: 'task.enqueue', sessionId, id: taskId, title: '核对雾港档案', intent: 'change', command: change,
      reads: reads ? [{ kind: 'object', id }] : [] });
    await expect.poll(async () => {
      const result: CollaborationView = await (await request.get('/api/agent/state')).json();
      return result.tasks.find(task => task.id === taskId)?.status;
    }).toBe(concurrent ? 'conflict' : 'completed');
    return taskId;
  }
  const fields = async () => (await state(request)).objects.find(object => object.id === id)!.fields;
  return { worldId, id, change, fields, person, history, hours, act };
}

test('queue, chat and history show one conflict and invalidate decisions when a newer revision arrives', async ({ page, request }) => {
  const { worldId, id, change, act, fields, person, history, hours } = await fogHarbor(request);
  const taskId = await change({ [person]: ['陆寻'], [hours]: ['上午'], [history]: ['新记'] }, false, { [hours]: ['午后'] });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(pageFor(worldId, 'tasks', taskId));
  const task = tab(page).locator('[data-task-id="' + taskId + '"]');
  await task.locator('.conflict-panel summary').press('Enter');
  await expect(task.locator('.conflict-panel pre')).toHaveText(['日出', '午后', '上午']);
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  const dock = page.locator('.assistant-dock');
  await dock.locator('.conflict-panel summary').press('Enter');
  await expect(dock.locator('.conflict-panel pre')).toHaveText(['日出', '午后', '上午']);
  await dock.getByRole('button', { name: '收起 AI' }).press('Enter');
  await page.goto(pageFor(worldId, 'history', 'changes'));
  const panel = tab(page).locator('.recovery-log .conflict-panel');
  await panel.locator('summary').press('Enter');
  const confirm = panel.getByRole('button', { name: '确认并重新核对权限' });
  const manual = panel.getByRole('button', { name: '手动合并' });
  await manual.press('Enter');
  await panel.getByLabel('合并文字').fill('平日午后');
  await expect(confirm).toBeEnabled();
  await commit(request, command(await state(request), worldId, [{ type: 'object.update', id, set: { [hours]: ['黄昏'] } }]));
  const before = (await state(request)).revision;
  await act({ type: 'session.create', id: crypto.randomUUID(), name: '另一会话' });
  await expect(panel.locator('pre')).toHaveText(['日出', '黄昏', '上午']);
  await expect(confirm).toBeDisabled();
  await manual.press('Enter');
  await expect(panel.getByLabel('合并文字')).toHaveValue('平日午后');
  await panel.getByRole('button', { name: '保留当前' }).press('Enter');
  await confirm.press('Enter');
  await expect(panel).toHaveCount(0);
  await expect.poll(async () => (await state(request)).revision).toBe(before + 1);
  expect(await fields()).toMatchObject({ [hours]: ['黄昏'], [person]: ['陆寻'], [history]: ['新记'] });
  const record = tab(page).locator('[data-revision="' + (before + 1) + '"]');
  await record.locator('summary').click();
  await expect(record).toContainText('开放时间 · 保留当前');
});

test('partial recovery from chat preserves later edits, retries a lost receipt and links the new history', async ({ page, request }) => {
  const { worldId, id, change, fields, person, history, hours } = await fogHarbor(request);
  const taskId = await change({ [person]: ['陆寻'], [history]: ['新记'] }, false);
  await change({ [hours]: ['午后'] }, true);
  await commit(request, command(await state(request), worldId, [{ type: 'object.update', id, set: { [history]: ['后来手改'] } }]));
  const before = (await state(request)).revision;
  await page.setViewportSize({ width: 320, height: 760 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(pageFor(worldId, 'tasks', taskId));
  const task = tab(page).locator('[data-task-id="' + taskId + '"]');
  await task.getByRole('button', { name: '撤回任务' }).press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('后来又被修改');
  await expect(dialog.getByRole('button', { name: '确认恢复' })).toHaveCount(0);
  await dialog.getByRole('button', { name: '取消' }).press('Enter');
  await expect(task.getByRole('button', { name: '撤回任务' })).toBeFocused();
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  const dock = page.locator('.assistant-dock');
  await dock.getByRole('combobox').filter({ hasText: '引用守门人' }).click();
  await page.getByRole('option', { name: '校对钟楼' }).click();
  await dock.getByRole('button', { name: '撤回部分修改' }).press('Enter');
  await expect(dialog.getByRole('checkbox', { name: /历史/ })).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /守门人/ }).press('Space');
  await dialog.getByRole('button', { name: /预览所选修改/ }).press('Enter');
  await expect(dialog).toContainText('阅读过');
  await expect(dialog).toContainText('陆原');
  await expect(dialog).not.toContainText('后来手改');
  expect((await state(request)).revision).toBe(before);
  let lost = false;
  await page.route('**/api/core/**', async route => {
    if (lost || route.request().method() !== 'POST' || !route.request().postDataJSON()?.confirm) return route.continue();
    lost = true;
    const response = await route.fetch();
    expect(response.ok(), await response.text()).toBe(true);
    await route.abort('failed');
  });
  await dialog.getByRole('button', { name: '确认恢复' }).press('Enter');
  await dialog.getByRole('button', { name: '核对并重试原操作' }).press('Enter');
  await dialog.getByRole('link', { name: '查看新历史' }).press('Enter');
  await expect(page).toHaveURL(new RegExp('/history/changes/v' + (before + 1) + '$'));
  await page.reload();
  const record = tab(page).locator('[data-revision="' + (before + 1) + '"]');
  await expect(record).toContainText('恢复来源');
  expect((await state(request)).revision).toBe(before + 1);
  expect(await fields()).toMatchObject({ [person]: ['陆原'], [history]: ['后来手改'], [hours]: ['午后'] });
});

test('session, operation and historical version previews only write after confirmation', async ({ page, request }) => {
  const { worldId, change, fields, person } = await fogHarbor(request);
  const base = (await state(request)).revision;
  await change({ [person]: ['陆寻'] }, false);
  await page.goto(pageFor(worldId, 'history', 'changes'));
  const row = (n: number) => tab(page).locator('[data-revision="' + n + '"]');
  await row(base + 1).locator('summary').click();
  const dialog = page.getByRole('dialog');
  await row(base + 1).getByRole('button', { name: '撤回整个会话' }).click();
  await expect(dialog).toContainText('校对钟楼');
  await expect(dialog.getByRole('button', { name: '确认恢复' })).toBeEnabled();
  await page.keyboard.press('Escape');
  expect((await state(request)).revision).toBe(base + 1);
  await row(base + 1).getByRole('button', { name: '撤回本次操作' }).click();
  await dialog.getByRole('button', { name: '确认恢复' }).click();
  await dialog.getByRole('button', { name: '关闭' }).click();
  expect((await fields())[person]).toEqual(['陆原']);
  await expect(row(base + 2)).toBeVisible();
  await row(base + 1).getByRole('button', { name: '恢复世界至此版本' }).click();
  await dialog.getByRole('button', { name: '确认恢复' }).click();
  await expect(dialog).toContainText('已恢复');
  expect((await fields())[person]).toEqual(['陆寻']);
  expect((await state(request)).revision).toBe(base + 3);
});

test('英文恢复预览保留作者字段，取消回焦，旧预览冲突后只恢复所选项',async({page,request},info)=>{
  const {worldId,id,person,hours,fields}=await fogHarbor(request);
  const custom=crypto.randomUUID();
  await commit(request,command(await state(request),worldId,[
    {type:'definition.put',definition:{id:custom,scope:worldId,name:'正文',type:'text',marks:[],constraints:{}}},
    {type:'object.update',id,set:{[custom]:['无']}},
  ]));
  await commit(request,command(await state(request),worldId,[{type:'object.update',id,set:{[custom]:['作者原话'],[person]:['陆寻']}}]));
  const initial=await state(request);
  const prompts=await (await request.get('/api/prompts')).json();
  const row=tab(page).locator('[data-revision="'+initial.revision+'"]');
  const url=pageFor(worldId,'history','changes');
  await page.goto(url);
  const original=await row.locator('summary').innerText();
  await page.goto('/#settings/language');
  await page.getByRole('combobox',{name:'界面语言'}).click();
  await page.getByRole('option',{name:'English'}).click();
  await page.goto(url);
  await page.reload();
  await expect(row.locator('summary')).toContainText('Revision '+initial.revision);
  expect(await row.locator('summary').innerText()).not.toEqual(original);
  await page.setViewportSize({width:320,height:760});
  await page.emulateMedia({reducedMotion:'reduce'});
  await row.locator('summary').press('Enter');
  const trigger=row.getByRole('button',{name:'Undo selected changes'});
  const dialog=page.getByRole('dialog');
  await trigger.press('Enter');
  await expect(dialog).toContainText('2 items');
  await expect(dialog.getByRole('checkbox',{name:/正文/})).toHaveCount(1);
  await expect(dialog).toContainText('作者原话');
  await expect(dialog).toContainText('无');
  await dialog.getByRole('button',{name:'Cancel'}).press('Enter');
  await expect(trigger).toBeFocused();
  expect(await state(request)).toEqual(initial);
  await trigger.press('Enter');
  await dialog.getByRole('checkbox',{name:/正文/}).press('Space');
  await dialog.getByRole('button',{name:'Preview selection (1)'}).press('Enter');
  await expect(dialog).toContainText('1 item');
  const confirm=dialog.getByRole('button',{name:'Confirm recovery'});
  await expect(confirm).toBeEnabled();
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
  await commit(request,command(await state(request),worldId,[{type:'object.update',id,set:{[hours]:['日落']}}]));
  await confirm.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText(/Preview.*again/);
  // Effective CSS viewport for 1280 × 1080 at 400% zoom.
  await page.setViewportSize({width:320,height:270});
  for(const dark of [false,true]){
    await page.evaluate(d=>document.documentElement.classList.toggle('dark',d),dark);
    const retry=dialog.getByRole('button',{name:'Preview again'});
    await retry.click({trial:true});
    await expect(dialog.locator('.recovery-scroll')).toBeHidden();
    await expect(retry).toBeInViewport({ratio:0.95});
    expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
    await page.screenshot({path:info.outputPath('conflict-'+dark+'.png')});
  }
  expect((await state(request)).revision).toBe(initial.revision+1);
  await dialog.getByRole('button',{name:'Preview again'}).click();
  await dialog.getByRole('checkbox',{name:/正文/}).press('Space');
  await dialog.getByRole('button',{name:'Preview selection (1)'}).press('Enter');
  await confirm.press('Enter');
  await expect(dialog).toContainText('Restored as revision');
  expect(await fields()).toMatchObject({[custom]:['无'],[person]:['陆寻'],[hours]:['日落']});
  expect((await (await request.get('/api/prompts')).json()).token).toBe(prompts.token);
  await dialog.getByRole('button',{name:'Close'}).press('Enter');
  await page.goto('/#settings/language');
  await page.getByRole('combobox',{name:'Interface language'}).click();
  await page.getByRole('option',{name:'简体中文'}).click();
  await page.goto(url);
  await expect(row.locator('summary')).toHaveText(original);
});
