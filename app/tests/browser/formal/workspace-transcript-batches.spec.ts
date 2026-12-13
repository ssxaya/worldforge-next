import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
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
    await materials.getByLabel('整理方式').selectOption('complete');
    await materials.getByRole('button', { name: '继续构思' }).click();
    await page.getByRole('dialog', { name: '开始构思' }).getByRole('button', { name: '仅生成建议' }).click();
    const dock = page.locator('.assistant-dock');
    const batches = page.getByRole('region', { name: '分批整理结果' });
    await expect(batches).toContainText('完整整理 · 3 批');
    const propose = async (name: string) => {
      await batches.getByText('编辑并采纳建议').click();
      await batches.getByLabel('条目名称').fill(name);
      await batches.getByRole('button', { name: '采纳并申请写入' }).click();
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
    expect(tasks.map(t => [t.adoption?.batch, t.status, Boolean(t.receipt)])).toEqual([
      [undefined, 'completed', false], [0, 'completed', true], [1, 'waiting', false],
    ]);
    expect(tasks.slice(1).every(t => t.adoption?.proposalId === tasks[0]!.id)).toBe(true);
    await batches.getByRole('button', { name: '下一批' }).click();
    await batches.getByText('编辑并采纳建议').click();
    await batches.getByLabel('条目名称').fill('待确认的塔');
    await expect(batches.getByRole('button', { name: '采纳并申请写入' })).toBeDisabled();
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
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});
