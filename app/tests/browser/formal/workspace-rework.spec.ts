import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { newWorld } from '../../../client/wiki.ts';
import type { CollaborationView } from '../../../contracts/collaboration.ts';
import { commit, state, pageFor } from './workbench-fixtures.ts';

test('select text, compare earlier versions and adopt once after a failed retry and reload', async ({ page, request }) => {
  const structure = { entries: [{ key: 'keeper', title: '守门人', fields: [{ name: '姓名', value: '沈风' }] }], relations: [] };
  const edits: string[] = [];
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const read = input.messages.some((m: { role: string }) => m.role === 'tool');
    if (!input.tools?.length) edits.push(JSON.parse(input.messages.at(-1).content).targets[0].text);
    const delta = input.tools?.length ? { tool_calls: [{ index: 0, id: read ? 'write' : 'read', function: read ?
      { name: 'suggest_blueprint', arguments: JSON.stringify({ message: '雾港提议', blueprint: '钟楼', structure }) } :
      { name: 'read_world', arguments: '{}' } }] } : { content: JSON.stringify({ replacements: edits.length === 2 ? [] :
        [{ key: 'entry.0.field.0.value', text: edits.length === 1 ? '林' : '陆风' }] }) };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: input.tools?.length ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const address = provider.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  const snapshot = async () => await (await request.get('/api/agent/state')).json() as CollaborationView;
  const action = async (data: object) => {
    const result = await request.post('/api/agent/actions', { data });
    expect(result.ok(), await result.text()).toBe(true);
  };
  try {
    const previous = await (await request.get('/api/agent/model')).json();
    const model = await request.put('/api/agent/model', { data: { provider: 'custom', baseUrl: 'http://127.0.0.1:' + address.port,
      model: 'revision-test', apiKey: 'fixture-only', expectedRevision: previous.revision } });
    expect(model.ok(), await model.text()).toBe(true);
    const world = newWorld(await state(request), '雾港', '');
    await commit(request, world.command);
    const revision = (await state(request)).revision;
    const sessionId = crypto.randomUUID(), id = crypto.randomUUID();
    await action({ type: 'session.create', id: sessionId, name: '雾港返工' });
    await action({ type: 'policy.update', sessionId, expectedVersion: 0, policy: {
      configured: true, initiative: 'suggest', contribution: 'expand',
      permissions: { read: 'allow', create: 'allow', modify: 'allow', delete: 'deny', save: 'allow', apply: 'allow' } } });
    await action({ type: 'task.compose', sessionId, id, request: {
      worldId: world.worldId, mode: 'suggest', prompt: '守门人叫什么？', quotes: [], expectedModelRevision: (await model.json()).revision } });
    await page.setViewportSize({ width: 320, height: 770 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(pageFor(world.worldId, 'create', 'draft'));
    const panel = page.getByRole('region', { name: 'AI 建议' });
    const launch = panel.getByRole('button', { name: '局部返工与版本对照' });
    await launch.press('Enter');
    const dialog = page.getByRole('dialog', { name: '局部返工' });
    const keeper = dialog.locator('summary').filter({ hasText: '守门人' });
    const submit = dialog.getByRole('button', { name: /提交返工/ });
    await keeper.click();
    const text = dialog.getByLabel('姓名 · 值原文');
    await text.focus();
    await text.press('Home');
    await text.press('Shift+ArrowRight');
    await dialog.getByRole('button', { name: '只返工选中文字' }).click();
    await dialog.getByLabel('返工意见').fill('沿用旧姓');
    await submit.click();
    const diff = dialog.getByRole('region', { name: '返工差异' });
    await expect(diff).toContainText('林风');
    const version = dialog.getByRole('combobox', { name: '当前版本' });
    await version.click();
    await page.getByRole('option', { name: '返工 1' }).click();
    await dialog.getByRole('checkbox', { name: '姓名 · 值' }).check();
    await dialog.getByLabel('返工意见').fill('再试另一个姓');
    await submit.click();
    await expect(dialog).toContainText('未按选区完整返回');
    await page.reload();
    await launch.click();
    await dialog.getByRole('button', { name: '恢复本次选区和意见' }).click();
    await expect(dialog.getByLabel('返工意见')).toHaveValue('再试另一个姓');
    await submit.click();
    await expect(dialog).toContainText('返工 3');
    await diff.getByRole('combobox').click();
    await page.getByRole('option', { name: '返工 3' }).click();
    await expect(diff).toContainText('陆风');
    await expect(diff).toContainText('林风');
    await dialog.getByRole('button', { name: '选用返工 1并返回' }).click();
    expect(edits).toEqual(['沈', '林风', '林风']);
    expect((await state(request)).revision).toBe(revision);
    await panel.getByRole('button', { name: '编辑并采纳建议' }).click();
    const editor = page.getByRole('dialog', { name: '编辑并采纳建议' });
    await expect(editor.getByLabel('字段值')).toHaveValue('林风');
    await editor.getByRole('button', { name: '采纳并申请写入' }).click();
    await expect.poll(async () => (await state(request)).revision).toBe(revision + 1);
    const tasks = (await snapshot()).tasks.filter(t => t.sessionId === sessionId);
    const writes = tasks.filter(t => t.receipt);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.adoption?.versionId).toBe(tasks[1]!.id);
    await page.getByRole('button', { name: '收起 AI' }).press('Enter');
    await expect(launch).toHaveCount(0);
    await panel.getByRole('button', { name: '查看返工记录' }).click();
    await expect(dialog).toContainText('返工 3');
    await expect(submit).toHaveCount(0);
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});
