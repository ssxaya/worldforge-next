import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import type { ModelRequest } from '../../../contracts/demo.ts';
import type { WorkspaceView } from '../../../contracts/workspace.ts';
import { titleOf, valuesFor } from '../../../client/wiki.ts';

test('formal creation starts with an old manuscript, adopts a structure and enters the same Wiki', async ({ page, request }) => {
  const recorded: ModelRequest[] = [];
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString()) as ModelRequest;
    recorded.push(input);
    const frame = !input.tools ? { content: 'OK' } : input.messages.some(message => message.role === 'tool')
      ? { tool_calls: [{ index: 0, id: 'write-1', function: { name: 'suggest_blueprint', arguments: JSON.stringify({
        message: '蓝图建议已生成', blueprint: '灯塔照亮整个星湾', structure: {
          entries: [{ key: 'tower', title: '潮塔', fields: [{ name: '灯色', value: '白' }, { name: '弃用字段', value: '旧' }] },
            { key: 'keeper', title: '守塔人' }, { key: 'extra', title: '弃用条目' }],
          relations: [{ title: '驻守', source: 'keeper', target: 'tower' }, { title: '弃用关系', source: 'tower', target: 'keeper' }],
          openQuestions: ['塔名还能再议。'],
        },
      }) } }] }
      : { tool_calls: [{ index: 0, id: 'read-1', function: { name: 'read_world', arguments: '{}' } }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: frame, finish_reason: input.tools ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const address = provider.address();
  if (!address || typeof address === 'string') throw new Error('Fixture model has no TCP port');
  const tab = () => page.locator('.live-tab').filter({ visible: true });
  try {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/#settings/collaboration');
    await page.getByRole('button', { name: '打开设置' }).click();
    await page.getByRole('link', { name: '模型连接' }).click();
    const settings = tab().getByRole('region', { name: '模型连接' });
    const providerList = settings.getByRole('combobox', { name: '模型服务商' });
    await providerList.focus();
    await providerList.press('Enter');
    const providers = page.getByRole('listbox');
    await expect(providers.getByRole('option')).toHaveText(['OpenAI / GPT', 'Anthropic / Claude', 'Google / Gemini', 'DeepSeek', '智谱 / GLM', '自定义 OpenAI 兼容']);
    await providers.getByRole('option', { name: 'Anthropic / Claude' }).click();
    await expect(settings.getByLabel('官方接口地址')).toHaveValue('https://api.anthropic.com/v1');
    await expect(settings.getByLabel('官方接口地址')).not.toBeEditable();
    await settings.getByLabel('模型密钥').fill('never-forward-this-key');
    await providerList.click();
    await providers.getByRole('option', { name: '自定义 OpenAI 兼容' }).click();
    await expect(providerList).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await expect(settings.getByLabel('模型密钥')).toHaveValue('');
    await settings.getByLabel('兼容接口地址').fill('http://127.0.0.1:' + address.port + '/v1/chat/completions');
    await settings.getByLabel('模型名称').fill('fixture-model');
    await settings.getByLabel('模型密钥').fill('fixture-not-a-real-secret');
    await settings.getByRole('button', { name: '保存连接设置' }).click();
    await settings.getByRole('button', { name: '测试连接' }).click();
    await expect(settings.getByText('连接测试通过。')).toBeVisible();
    expect(await (await request.get('/api/agent/model')).text()).not.toContain('fixture-not-a-real-secret');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/');
    await page.getByRole('tabpanel').getByRole('link', { name: '创建世界', exact: true }).click();
    await tab().getByRole('textbox', { name: '世界名称' }).fill('星湾共创测试');
    await tab().getByRole('textbox', { name: '灵感描述' }).fill('手工填写的灯塔灵感');
    await tab().getByLabel('添加 TXT 或 Markdown 旧稿').setInputFiles({ name: '潮汛旧稿.md', mimeType: 'text/markdown', buffer: Buffer.from('灯塔只在新月开放。') });
    await tab().getByRole('button', { name: '开始共创' }).click();
    await expect(page).toHaveURL(/#world\/[a-f0-9-]+\/create\/draft$/);
    const worldId = new URL(page.url()).hash.split('/')[1]!;
    await expect(tab().getByRole('textbox', { name: '灵感描述' })).toHaveValue('手工填写的灯塔灵感');
    const dock = page.getByRole('complementary', { name: 'AI 协作' });
    await expect(dock.getByRole('list', { name: '已引用的资料' })).toContainText('潮汛旧稿.md');
    await dock.getByLabel('向 AI 提问').fill('根据灵感准备蓝图');
    await dock.getByRole('button', { name: '发送给 AI' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '仅生成建议' }).click();
    const card = dock.locator('[data-task-id]').first();
    await expect(card.getByText('等待授权', { exact: true })).toBeVisible();
    const id = await card.getAttribute('data-task-id');
    await expect(tab().getByRole('link', { name: '查看蓝图协作任务' })).toHaveAttribute('href', '#world/' + worldId + '/tasks/' + id);
    expect(recorded).toHaveLength(1);
    await card.getByRole('button', { name: '仅授权本任务列出的操作' }).click();
    await expect(card.getByText('已完成', { exact: true })).toBeVisible();
    await expect(dock.getByText('蓝图建议已生成', { exact: true })).toBeVisible();
    await dock.getByRole('button', { name: '收起 AI' }).click();
    const before = await (await request.get('/api/core/snapshot')).json() as WorkspaceView;
    expect(before.state.objects.filter(object => object.worldId === worldId)).toHaveLength(1);
    await tab().getByText('编辑并采纳建议', { exact: true }).click();
    await tab().getByLabel('建议蓝图').fill('灯塔照亮整个星湾，春分换灯。');
    await tab().getByLabel('条目名称').first().fill('新月潮塔');
    await tab().getByLabel('字段值').first().fill('蓝');
    await tab().getByRole('button', { name: '移除此字段建议' }).last().click();
    await tab().getByRole('button', { name: '移除此条目及关联建议' }).last().click();
    await tab().getByLabel('关系名称').first().fill('夜间驻守');
    await tab().getByRole('button', { name: '移除此关系建议' }).last().click();
    await tab().getByRole('button', { name: '采纳并申请写入' }).click();
    await tab().getByRole('link', { name: '查看采纳任务' }).click();
    const adoption = tab().locator('[data-task-id]').first();
    await expect(adoption.getByText('等待授权', { exact: true })).toBeVisible();
    const adoptionId = await adoption.getAttribute('data-task-id');
    await adoption.getByRole('button', { name: '仅授权本任务列出的操作' }).click();
    await expect(adoption.getByText('已完成', { exact: true })).toBeVisible();
    await page.getByRole('tab', { name: '创建世界' }).click();
    await expect(tab().getByRole('textbox', { name: '灵感描述' })).toHaveValue('灯塔照亮整个星湾，春分换灯。');
    await expect(tab().getByRole('list', { name: '已写入条目' })).toContainText('新月潮塔');
    await tab().getByRole('button', { name: '确认创建', exact: true }).click();
    await expect(page).toHaveURL(/\/wiki\/index$/);
    await tab().getByRole('link', { name: '新月潮塔', exact: true }).click();
    await expect(tab().getByRole('heading', { name: '新月潮塔', exact: true })).toBeVisible();
    expect(recorded).toHaveLength(3);
    expect(recorded[2]?.messages.find(message => message.role === 'tool')?.content).toContain('手工填写的灯塔灵感');
    expect(recorded[2]?.messages.find(message => message.role === 'tool')?.content).toContain('灯塔只在新月开放。');
    const snapshot = await (await request.get('/api/core/snapshot')).json() as WorkspaceView;
    expect(snapshot.history.filter(record => record.taskId === id)).toHaveLength(0);
    expect(snapshot.history.filter(record => record.taskId === adoptionId)).toHaveLength(1);
    const relation = snapshot.state.objects.find(object => object.worldId === worldId && titleOf(snapshot.state, object) === '夜间驻守')!;
    expect(valuesFor(snapshot.state, relation, 'target')).toEqual([{ ref: new URL(page.url()).hash.split('/').at(-1) }]);
    expect(snapshot.state.objects.map(object => titleOf(snapshot.state, object))).not.toContain('弃用条目');
    expect(snapshot.state.objects.map(object => titleOf(snapshot.state, object))).not.toContain('弃用关系');
    expect(snapshot.state.definitions.some(definition => definition.name === '弃用字段')).toBe(false);
    const adoptedEntry = snapshot.state.objects.find(object => titleOf(snapshot.state, object) === '新月潮塔')!;
    const adoptedField = snapshot.state.definitions.find(definition => definition.name === '灯色')!;
    expect(adoptedEntry.fields[adoptedField.id]).toEqual(['蓝']);
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});
