import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { commit, state } from './workbench-fixtures.ts';
import { command, encodeText } from '../../../client/wiki.ts';
import type { CollaborationView } from '../../../contracts/collaboration.ts';

test('complete extraction keeps one turn and independent batch receipts across reload', async ({ page, request }) => {
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const read = input.messages.some((m: { role: string }) => m.role === 'tool');
    const entry = { key: 'tower', title: '潮塔', concept: '地点', basis: { kind: 'source', sourceIndex: 0, excerpt: '潮塔' } };
    const structure = { entries: [entry], relations: [] };
    const delta = input.tools ? { tool_calls: [{ index: 0, id: read ? 'write' : 'read', function: read ?
      { name: 'suggest_blueprint', arguments: JSON.stringify({ message: '已整理三份稿件', blueprint: '海港', structure,
        assessment: { established: ['港口'], deferred: [] } }) } : { name: 'read_world', arguments: '{}' } }] }
      : { content: JSON.stringify({ notes: '海边', structure }) };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: input.tools ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const address = provider.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  const snapshot = async () => await (await request.get('/api/agent/state')).json() as CollaborationView;
  try {
    const previous = await (await request.get('/api/agent/model')).json();
    const model = await request.put('/api/agent/model', { data: { provider: 'custom', baseUrl: 'http://127.0.0.1:' + address.port,
      model: 'batch-test', noApiKey: true, expectedRevision: previous.revision } });
    expect(model.ok(), await model.text()).toBe(true);
    const policy = await request.post('/api/agent/actions', { data: { type: 'policy.update', expectedVersion: (await snapshot()).defaults.version,
      policy: { configured: true, initiative: 'suggest', contribution: 'expand', permissions: { read: 'allow', create: 'ask', modify: 'ask', delete: 'deny', save: 'ask', apply: 'ask' } } } });
    expect(policy.ok(), await policy.text()).toBe(true);
    await page.goto('/#create/draft');
    await page.getByRole('textbox', { name: '世界名称' }).fill('群岛档案');
    await page.getByRole('button', { name: '构思', exact: true }).click();
    const materials = page.getByRole('dialog', { name: '构思材料' });
    await materials.getByLabel('添加 TXT 或 Markdown 旧稿').setInputFiles([1,2,3].map(n => ({
      name: '卷' + n + '.txt', mimeType: 'text/plain', buffer: Buffer.from('潮塔' + n),
    })));
    await materials.getByRole('combobox', { name: '整理方式' }).click();
    await page.getByRole('option', { name: '完整整理' }).click();
    await materials.getByLabel('每次启动或继续最多调用').fill('3');
    const unlimited = materials.getByRole('checkbox', { name: '无上限' });
    await unlimited.check();
    await expect(materials.getByLabel('每次启动或继续最多调用')).toHaveValue('10000');
    await expect(materials.getByText(/可能产生较高费用/)).toBeVisible();
    await unlimited.uncheck();
    await expect(materials.getByLabel('每次启动或继续最多调用')).toHaveValue('3');
    await materials.getByRole('button', { name: '继续构思' }).click();
    const confirm = page.getByRole('dialog', { name: '开始构思' });
    await expect(confirm.getByText(/完整整理只生成建议/)).toBeVisible();
    for (const name of ['按授权应用建议','全部授权']) {
      await expect(confirm.getByRole('button', { name })).toBeVisible();
      await expect(confirm.getByRole('button', { name })).toBeDisabled();
    }
    await page.getByRole('dialog', { name: '开始构思' }).getByRole('button', { name: '仅生成建议' }).click();
    const dock = page.locator('.assistant-dock');
    const resume = dock.getByRole('button', { name: '继续原任务' });
    await expect(resume).toBeVisible();
    await expect(dock.getByText(/已用完本次 3 次调用/)).toHaveCount(1);
    const paused = (await snapshot()).tasks.at(-1)!;
    await dock.getByLabel('继续调用上限').fill('2');
    await expect(resume).toBeDisabled();
    await dock.getByLabel('继续调用上限').fill('8');
    await dock.getByRole('checkbox', { name: '无上限' }).check();
    await expect(dock.getByLabel('继续调用上限')).toHaveValue('10000');
    await dock.getByRole('checkbox', { name: '无上限' }).uncheck();
    await expect(dock.getByLabel('继续调用上限')).toHaveValue('8');
    await resume.click();
    const batches = page.getByRole('region', { name: '分批整理结果' });
    await expect(batches).toContainText('完整整理 · 3 批');
    const editor = page.getByRole('dialog', { name: /编辑并采纳建议/ });
    const propose = async (name: string) => {
      await batches.getByText('编辑并采纳建议').click();
      await editor.getByLabel('条目名称').fill(name);
      await editor.getByRole('button', { name: '采纳并申请写入' }).click();
      await expect(dock.getByRole('heading', { name: '等待授权' })).toBeVisible();
    };
    await expect(dock.locator('.user-message')).toHaveCount(1);
    await propose('东塔');
    await dock.getByRole('button', { name: '仅本次', exact: true }).click();
    await expect(batches.getByText('本批已采纳')).toBeVisible();
    await batches.getByRole('button', { name: '下一批' }).click();
    await propose('西塔');
    const world = new URL(page.url()).hash.split('/')[1];
    const tasks = (await snapshot()).tasks.filter(t => t.conversation?.worldId === world);
    expect(tasks[0]!.id).toBe(paused.id);
    expect(tasks.map(t => [t.adoption?.batch, t.status, Boolean(t.receipt)])).toEqual([
      [undefined, 'completed', false], [0, 'completed', true], [1, 'waiting', false],
    ]);
    expect(tasks.slice(1).every(t => t.adoption?.proposalId === tasks[0]!.id)).toBe(true);
    await batches.getByRole('button', { name: '下一批' }).click();
    await batches.getByText('编辑并采纳建议').click();
    await editor.getByLabel('条目名称').fill('待确认的塔');
    await expect(editor.getByRole('button', { name: '采纳并申请写入' })).toBeDisabled();
    await page.reload();
    await page.getByRole('button', { name: 'AI', exact: true }).click();
    await expect(dock.getByRole('heading', { name: '等待授权' })).toBeVisible();
    await expect(dock.locator('.user-message')).toHaveCount(1);
    await expect(dock.locator('.assistant-message')).toHaveCount(1);
    await expect(dock).toContainText('3 批 · 1 批已写入 · 1 批待授权');
    await dock.getByText('查看本轮详情').click();
    await expect(dock.getByRole('link', { name: /第 1 批 · 已写入/ })).toHaveAttribute('href', new RegExp(tasks[1]!.id + '$'));
    await expect(dock.getByRole('link', { name: /第 2 批 · 等待授权/ })).toHaveAttribute('href', new RegExp(tasks[2]!.id + '$'));
    await dock.getByRole('button', { name: '仅本次', exact: true }).click();
    await expect(dock).toContainText('3 批 · 2 批已写入');
    await expect(dock.locator('.user-message')).toHaveCount(1);
    await expect(dock.getByRole('heading', { name: '等待授权' })).toHaveCount(0);
    await dock.getByRole('link', { name: /第 1 批 · 已写入/ }).click();
    await expect(page.getByRole('tabpanel').locator('.task-record').first()).toHaveAttribute('data-task-id', tasks[1]!.id);

    await commit(request, command(await state(request), world!, Array.from({ length: 13 }, (_, i) => ({
      type: 'resource.put' as const, id: crypto.randomUUID(), worldId: world!, path: '史料/' + i + '/同名.txt',
      mime: 'text/plain', content: encodeText('潮塔' + i),
    }))));
    await page.reload();
    await page.getByRole('button', { name: 'AI', exact: true }).click();
    await expect(dock.locator('.user-message')).toHaveCount(1);
    await dock.getByRole('button', { name: '引用文件' }).click();
  await page.getByRole('dialog', { name: '添加' }).getByRole('button', { name: '空间' }).click();
    const picker = page.getByRole('dialog', { name: '从空间引用' });
    await picker.getByLabel('筛选空间文件').fill('史料/');
    await expect(picker).toContainText('阶段构思');
    for (const item of await picker.getByRole('checkbox').all()) await item.check();
    await picker.getByRole('button', { name: '下一页' }).click();
    await picker.getByRole('checkbox').check();
    await expect(picker).toContainText('13 / 10000');
    await page.keyboard.press('Escape');
    await dock.getByLabel('向 AI 提问').fill('加上十三份史料');
    const submissions: string[] = [];
    await page.route('**/api/agent/actions', async route => {
      const action = route.request().postDataJSON();
      if (action.type === 'task.compose') {
        submissions.push(action.id);
        if (submissions.length === 1) {
          const response = await route.fetch();
          expect(response.ok()).toBe(true);
          return route.abort();
        }
      }
      return route.continue();
    });
    const submission = page.waitForRequest(req => req.url().endsWith('/api/agent/actions') && req.postDataJSON().type === 'task.compose');
    await dock.getByRole('button', { name: '发送给 AI' }).click();
    const action = (await submission).postDataJSON();
    expect(action.request.quotes).toHaveLength(13);
    expect(action.request.phase).toBe('refine');
    await expect(dock.locator('.user-message')).toHaveCount(2);
    await expect(dock.getByLabel('向 AI 提问')).toHaveValue('加上十三份史料');
    await dock.getByRole('button', { name: '重试原发送' }).click();
    await expect(dock.getByLabel('向 AI 提问')).toHaveValue('');
    expect(submissions).toEqual([action.id, action.id]);
    expect((await snapshot()).tasks.filter(t => t.conversation?.worldId === world && !t.adoption)).toHaveLength(2);
    await expect(dock.locator('.user-message')).toHaveCount(2);
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});
