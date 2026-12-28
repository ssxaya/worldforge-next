import { readFile } from 'node:fs/promises';
import { agentLogSchema } from '../../../contracts/agent-log.ts';
import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import type { CollaborationView } from '../../../contracts/collaboration.ts';
import type { WorkspaceView } from '../../../contracts/workspace.ts';
import { titleOf, valuesFor } from '../../../client/wiki.ts';

type ModelRequest = { messages: { role: string; content: string }[]; tools?: unknown[] };

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(release => { resolve = release; });
  return { promise, resolve };
}

test('formal ideation starts automatically with multiple manuscripts, answers questions and adopts a structure', async ({ page, request }, testInfo) => {
  const longBasis = '灯塔只在新月开放。' + 'Observation'.repeat(16);
  const recorded: ModelRequest[] = [];
  let connectionDropped = false;
  const beginPartial = latch();
  const disconnect = latch();
  const finishSuggestion = latch();
  let streamRetry = true;
  const provider = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(req.url === '/v1/models' ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fixture-model' }, { id: 'other' }] }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString()) as ModelRequest;
    recorded.push(input);
    const correction = input.messages.findLast(message => message.role === 'user')?.content.includes('补充开放时段');
    if (!connectionDropped && input.tools && input.messages.some(message => message.role === 'tool')) {
      connectionDropped = true;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': connected\n\n');
      await beginPartial.promise;
      const content = '我从稿件中读到了灯塔。'.repeat(24);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content, reasoning_content: '内部推理' } }] })}\n\n`);
      res.write('data: {"choices":[{"delta":{"content":"\\n正在生成部分回复"}}]}\n\n');
      await disconnect.promise;
      res.destroy();
      return;
    }
    const fog = input.messages.some(m=>m.role==='tool' && m.content.includes('雾港每晚封港'));
    const expanded = streamRetry && input.messages.some(item => item.role === 'tool' && item.content.includes(longBasis));
    const frame = !input.tools ? { content: 'OK' } : input.messages.some(message => message.role === 'tool')
      ? { tool_calls: [{ index: 0, id: 'write-1', function: { name: 'suggest_blueprint', arguments: JSON.stringify(fog ? {
        message:'雾港雏形',blueprint:'雾港每晚封港。',assessment:{established:['封港'],deferred:['缺钟原因']},
        structure:{entries:[{key:'port',title:'雾港',concept:'地点',basis:{kind:'blueprint',excerpt:'雾港每晚封港。'},
          body:'雾港每晚封港。去年冬天只响了两声钟，末船留到了春天。'}],relations:[]},
      } : correction ? {
        message: '已把开放时段补进现有雏形', blueprint: '手工改过的星塔在春分夜开放。',
        assessment: { established: ['开放时段已明确'], deferred: ['建造年代'] },
        structure: { entries: [], relations: [], openQuestions: ['塔名可以以后再定。'] },
      } : {
        message: '蓝图建议已生成', blueprint: '灯塔照亮整个星湾',
        assessment: { established: ['已有灯塔、守塔人与值守关系'], deferred: ['建造年代'] },
        questions: input.messages.at(-2)?.content?.includes('海雾守夜') ? [] : [
          { title: '灯塔何时开放？', description: '根据旧稿确定开放时间。', options: ['只在新月', '每晚'] },
          { title: '谁负责守夜？', description: '值守关系还缺负责人。', options: ['塔主', '巡逻队'] },
        ],
        structure: {
          entries: [{ key: 'tower', body:'新月灯光。', title: '潮塔', concept: '地点', basis: expanded ? { kind: 'source', sourceIndex: 0, excerpt: longBasis } : { kind: 'candidate' }, fields: [{ name: '灯色', value: '白' }, { name: '弃用字段', value: '旧' }] },
            { key: 'keeper', body:'守塔人的职责是值守。', title: '守塔人', concept: '人物', basis: { kind: 'candidate' } },
            ...Array.from({ length: expanded ? 6 : 0 }, (_, i) => ({ key: 'bay' + i, body:'观测海岸。', title: '沿岸观测站' + i, concept: '地点', basis: { kind: 'candidate' } })),
            { key: 'extra', body:'沿岸居民。', title: '弃用条目', concept: '人物', basis: { kind: 'candidate' } }],
          relations: [{ title: '驻守', source: 'keeper', target: 'tower', basis: { kind: 'candidate' } }, { title: '弃用关系', source: 'tower', target: 'keeper', basis: { kind: 'candidate' } }],
          openQuestions: ['塔名还能再议。'],
        },
      }) } }] }
      : { tool_calls: [{ index: 0, id: 'read-1', function: { name: 'read_world', arguments: '{}' } }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (streamRetry && frame.tool_calls?.[0]?.function.name === 'suggest_blueprint') {
      streamRetry = false;
      const call = frame.tool_calls[0];
      const args = call.function.arguments;
      const split = args.indexOf('议') + 1;
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ ...call, function: { ...call.function, arguments: args.slice(0, split) } }] } }] })}\n\n`);
      await finishSuggestion.promise;
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(split) } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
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
    await page.route('**/api/agent/model/catalog', route => route.request().postDataJSON().provider === 'custom'
      ? route.continue() : route.fulfill({ json: { models: [], fetchedAt: Date.now(), stale: false } }));
    await settings.getByLabel('模型密钥').fill('never-forward-this-key');
    await providerList.click();
    await providers.getByRole('option', { name: '自定义 OpenAI 兼容' }).click();
    await expect(providerList).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await settings.getByLabel('不使用 API 密钥').uncheck();
    await expect(settings.getByLabel('模型密钥')).toHaveValue('');
    await settings.getByLabel('兼容接口地址').fill('http://127.0.0.1:' + address.port + '/v1/chat/completions');
    await settings.getByLabel('模型密钥').fill('fixture-not-a-real-secret');
    await settings.getByLabel('模型密钥').press('Tab');
    await settings.locator('summary').filter({ hasText: '查找并选择型号' }).press('Enter');
    await settings.getByLabel('搜索型号').fill('fixture');
    await settings.getByRole('button', { name: /fixture-model/ }).press('Enter');
    await expect(settings.getByLabel('搜索型号')).toBeHidden();
    await expect(settings.locator('.model-catalog summary')).toBeFocused();
    expect(await settings.locator('.model-current').evaluate(el =>
      Math.abs(el.clientWidth - el.closest('summary')!.clientWidth) <= 2)).toBe(true);
    await expect(settings.getByLabel('模型名称')).toHaveValue('fixture-model');
    await expect(settings.getByRole('combobox', { name: '新任务推理强度' })).toHaveText('自动');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await settings.getByRole('button', { name: '保存连接设置' }).click();
    await settings.getByRole('button', { name: '测试连接' }).click();
    await expect(settings.getByText('连接测试通过。')).toBeVisible();
    await expect(settings.getByLabel('模型密钥')).toHaveValue('');
    await expect(settings.getByText('密钥已保存。输入新的密钥可替换。')).toBeVisible();
    expect(await (await request.get('/api/agent/model')).text()).not.toContain('fixture-not-a-real-secret');
    const logPanel = settings.getByRole('region', { name: 'Agent 测试日志' });
    const summaryButton = logPanel.getByRole('button', { name: '下载精简日志' });
    await settings.getByLabel('模型名称').fill('unsaved-model');
    const compactFile = page.waitForEvent('download');
    await summaryButton.press('Enter');
    const compact = await compactFile;
    expect(compact.suggestedFilename()).toMatch(/^worldforge-agent-summary-.*[.]json$/);
    const summaryText = await readFile(await compact.path(), 'utf8');
    const summary = agentLogSchema.parse(JSON.parse(summaryText));
    expect(summary.mode).toBe('summary');
    expect(summary.runs.at(-1)).toMatchObject({ agent: 'Connection check', status: 'completed', requests: 1, httpStatus: 200 });
    expect(summary.runs.at(-1)!.bytesReceived).toBeGreaterThan(0);
    expect(summaryText).not.toMatch(/fixture-model|fixture-not-a-real-secret|请只回复|details/);
    await expect(settings.getByLabel('模型名称')).toHaveValue('unsaved-model');
    await settings.getByLabel('模型名称').fill('fixture-model');
    await expect(logPanel.getByRole('status')).toContainText('已请求下载');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.screenshot({ path: testInfo.outputPath('agent-log-mobile.png') });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(settings.getByRole('button', { name: '刷新型号' })).toBeEnabled();
    const rightEdge = async (selector: string) => settings.locator(selector).first().evaluate(el => el.getBoundingClientRect().right);
    const end = await rightEdge('[data-slot="select-trigger"]');
    for (const selector of ['.model-catalog button', '.model-current', '.model-buttons', '.model-logs button'])
      expect(await rightEdge(selector)).toBeCloseTo(end, 0);
    await settings.screenshot({ path: testInfo.outputPath('model-settings.png'), animations: 'disabled' });
    await page.goto('/#settings/creation');
    await tab().getByRole('combobox', { name: '蓝图应用方式' }).click();
    await page.getByRole('option', { name: '按授权应用建议' }).click();
    await page.reload();
    await expect(tab().getByRole('combobox', { name: '蓝图应用方式' })).toHaveText('按授权应用建议');
    await page.goto('/');
    await page.getByRole('tabpanel').getByRole('link', { name: '创建世界', exact: true }).click();
    await tab().getByRole('textbox', { name: '世界名称' }).fill('星湾共创测试');
    await tab().getByRole('textbox', { name: '世界设定' }).fill('手工填写的灯塔灵感');
    await expect(page.getByLabel('添加 TXT 或 Markdown 旧稿')).toHaveCount(0);
    const start = tab().getByRole('button', { name: '构思', exact: true });
    await start.click();
    const materials = page.getByRole('dialog', { name: '构思材料' });
    const upload = materials.getByLabel('添加 TXT 或 Markdown 旧稿');
    const nextStep = materials.getByRole('button', { name: '继续构思' });
    await upload.setInputFiles([
      { name: '潮汛旧稿.md', mimeType: 'text/markdown', buffer: Buffer.from(longBasis) },
      { name: '港湾守卫.txt', mimeType: 'text/plain', buffer: Buffer.from('灰港的守卫叫阿岚。') },
    ]);
    await expect(materials.getByRole('list', { name: '待保存的材料' })).toContainText('港湾守卫.txt');
    await expect(materials.locator('[data-slot=dialog-footer]')).toHaveCSS('border-top-width', '0px');
    await page.screenshot({ path: testInfo.outputPath('materials.png'), animations: 'disabled' });
    await nextStep.click();
    const launch = page.getByRole('dialog', { name: '开始构思' });
    await expect(launch.locator('[data-slot=dialog-footer]')).toHaveCSS('border-top-width', '0px');
    await expect(launch).toHaveAccessibleDescription('提问与获准权限，通过交流初始化、创建并完善你的世界观');
    await expect(launch.getByRole('button')).toHaveText(['取消', '仅生成建议', '按授权应用建议', '全部授权']);
    await expect(launch.getByRole('button', { name: '按授权应用建议' })).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('01-构思授权.png'), animations: 'disabled' });
    await expect(launch.getByLabel('同时生成条目正文')).toBeChecked();
    await launch.getByLabel('同时生成条目正文').uncheck();
    await launch.getByRole('button', { name: '取消' }).click();
    await expect(start).toBeFocused();
    expect(recorded).toHaveLength(1);
    await start.click();
    await expect(materials).toContainText('潮汛旧稿.md');
    await expect(materials).toContainText('港湾守卫.txt');
    await nextStep.click();
    await launch.getByRole('button', { name: '仅生成建议' }).click();
    await expect(page).toHaveURL(/#world\/[a-f0-9-]+\/create\/draft$/);
    const worldId = new URL(page.url()).hash.split('/')[1]!;
    await expect(tab().getByRole('textbox', { name: '世界设定' })).toHaveValue('手工填写的灯塔灵感');
    const dock = page.getByRole('complementary', { name: 'AI 协作' });
    const card = dock.locator('[data-task-id]').first();
    await expect(card.getByText('等待授权', { exact: true })).toBeVisible();
    const id = await card.getAttribute('data-task-id');
    await expect(card).toContainText('潮汛旧稿.md');
    const disclosure = card.getByRole('button', { name: /展开全部/ });
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await page.screenshot({ path: testInfo.outputPath('05-授权摘要.png'), animations: 'disabled' });
    await disclosure.click();
    await expect(card).toContainText('港湾守卫.txt');
    await card.getByRole('button', { name: '收起详情' }).click();
    await expect(tab().getByText('蓝图协作进度', { exact: true })).toHaveCount(0);
    expect(recorded).toHaveLength(1);
    await card.getByRole('button', { name: '本对话允许读取' }).click();
    const progress = dock.locator('.assistant-task-progress');
    const dot = progress.locator('.assistant-task-dots > span').first();
    await expect(progress).toContainText('正在分析');
    await expect(dot).toHaveCSS('animation-name', 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(dot).toHaveCSS('animation-name', 'assistant-wait-dot');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    beginPartial.resolve();
    const preview = progress.locator('.assistant-task-preview');
    await expect(preview).toContainText('正在生成部分回复');
    await expect(progress.locator('.assistant-task-step')).toHaveCount(0);
    await expect(progress.locator('.assistant-task-dots > span')).toHaveCount(7);
    expect(await preview.evaluate(el => getComputedStyle(el).color !== getComputedStyle(el.parentElement!).color)).toBe(true);
    await expect(dock.locator('.assistant-message')).toHaveCount(0);
    await expect(dock).not.toContainText('内部推理');
    expect(await preview.evaluate(row => row.scrollHeight === row.clientHeight && getComputedStyle(row).whiteSpace === 'nowrap')).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const zoom of [1, 1.25, 1.5]) {
      await page.evaluate(scale => { document.documentElement.style.zoom = String(scale); }, zoom);
      await expect.poll(() => preview.evaluate(row => {
        const rect = row.getBoundingClientRect();
        const span = row.firstElementChild!.getBoundingClientRect();
        const dots = row.parentElement!.querySelector('.assistant-task-dots')!.getBoundingClientRect();
        return Math.abs(rect.right - span.right) < 1 && rect.right <= innerWidth + 1 && rect.width > 70 &&
          dots.left > 0 && dots.right < rect.left && row.scrollHeight === row.clientHeight;
      })).toBe(true);
    }
    await page.screenshot({ path: testInfo.outputPath('progress.png') });
    await page.evaluate(() => { document.documentElement.style.zoom = ''; });
    await page.setViewportSize({ width: 1440, height: 1000 });
    disconnect.resolve();
    await expect(dock.getByRole('alert')).toContainText('模型消息流已中断');
    await expect(preview).toHaveCount(0);
    await expect(dock.locator('[data-task-id]').first()).toHaveAttribute('data-task-id', id!);
    await page.screenshot({ path: testInfo.outputPath('03-消息中断原地恢复.png') });
    const exportChat = dock.getByRole('button', { name: '下载对话日志' });
    await page.route('**/api/agent/log', route => route.abort(), { times: 1 });
    await exportChat.click();
    await expect(dock.getByText('下载失败，请重试。')).toBeVisible();
    const chatFile = page.waitForEvent('download');
    await exportChat.click();
    const chatText = await readFile(await (await chatFile).path(), 'utf8');
    const chatLog = agentLogSchema.parse(JSON.parse(chatText));
    expect(chatLog.conversation?.taskId).toBe(id);
    expect(chatLog.tasks.every(t => t.sessionId === chatLog.conversation!.sessionId)).toBe(true);
    expect(chatLog.runs.some(r => r.taskId === id)).toBe(true);
    expect(chatLog.runs.every(r => chatLog.tasks.some(t => t.id === r.taskId))).toBe(true);
    expect(chatText).not.toContain('fixture-not-a-real-secret');
    await dock.getByRole('button', { name: '继续原任务' }).click();
    await expect(preview).toHaveText('蓝图建议');
    finishSuggestion.resolve();
    await expect(dock.getByText('蓝图建议已生成', { exact: true })).toBeVisible();
    await expect(preview).toHaveCount(0);
    const modelTrigger = dock.getByRole('button', { name: 'fixture-model' });
    await modelTrigger.click();
    const quick = page.getByRole('dialog', { name: '模型快捷设置' });
    await expect(quick.getByRole('combobox', { name: '蓝图应用方式' })).toHaveCount(0);
    await expect(modelTrigger).toBeFocused();
    await expect(quick).toHaveAttribute('data-side', 'top');
    await expect(quick).toHaveCSS('padding-top', '10px');
    await tab().getByRole('textbox', { name: '世界名称' }).click();
    await expect(quick).toBeHidden();
    await modelTrigger.click();
    await expect(quick.getByRole('combobox', { name: '切换默认模型' })).toContainText('fixture-model');
    await expect(quick.getByRole('combobox', { name: '推理强度' })).toContainText('自动');
    await page.screenshot({ path: testInfo.outputPath('06-模型快捷卡.png'), animations: 'disabled' });
    await quick.locator('summary').click();
    await expect(quick.getByRole('combobox', { name: '协作主动性' })).toBeVisible();
    await expect(quick.getByRole('combobox', { name: '协作操作权限' })).toBeVisible();
    await expect(quick.getByRole('combobox', { name: '协作创作参与度' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dock.getByRole('button', { name: 'fixture-model' })).toBeFocused();
    const questions = dock.locator('.question-card');
    await expect(questions).toContainText('1/2');
    await expect(tab().getByRole('region', { name: 'AI 建议' })).toContainText('潮塔');
    await page.screenshot({ path: testInfo.outputPath('02-中央草案与询问卡.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(questions).toContainText('1/2');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({ path: testInfo.outputPath('04-窄屏询问卡.png') });
    await questions.getByRole('button', { name: '只在新月' }).click();
    await expect(questions.getByRole('button', { name: '提交回答' })).toHaveCount(0);
    await questions.getByRole('button', { name: '下一题' }).click();
    await questions.getByLabel('自主回答').fill('海雾守夜');
    await questions.getByRole('button', { name: '上一题' }).click();
    await expect(questions.getByLabel('自主回答')).toHaveValue('只在新月');
    await questions.getByRole('button', { name: '下一题' }).click();
    await expect(questions.getByLabel('自主回答')).toHaveValue('海雾守夜');
    await questions.getByRole('button', { name: '提交回答' }).click();
    await expect(dock.getByText('蓝图建议已生成', { exact: true })).toHaveCount(2);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await dock.getByRole('button', { name: '收起 AI' }).click();
    await page.setViewportSize({ width: 320, height: 800 });
    const proposals = tab().getByRole('region', { name: 'AI 建议' });
    const entries = proposals.getByRole('list', { name: '条目建议' }).first();
    await expect(entries.getByRole('listitem')).toHaveCount(9);
    await expect(entries).toContainText(longBasis);
    await expect(proposals.getByRole('region', { name: '雏形完成情况' }).first()).toContainText('建造年代');
    const more = proposals.getByRole('button', { name: '查看更多' }).first();
    await more.press('Enter');
    await expect(proposals.getByRole('button', { name: '收起', exact: true }).first()).toBeVisible();
    await entries.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('basis.png') });
    const toggle = proposals.getByText('编辑并采纳建议', { exact: true }).first();
    await toggle.click();
    const editing = page.getByRole('dialog', { name: /编辑并采纳建议/ });
    await expect(editing.getByRole('navigation', { name: '建议目录' })).toBeVisible();
    await expect(editing.getByLabel('条目名称')).toHaveCount(9);
    await editing.getByLabel('条目名称').first().fill('窄屏编辑');
    await page.screenshot({ path: testInfo.outputPath('proposal.png') });
    expect(await editing.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
    await page.keyboard.press('Escape');
    expect(await proposals.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
    await toggle.click();
    await expect(editing.getByLabel('条目名称').first()).toHaveValue('窄屏编辑');
    await editing.getByRole('button', { name: '暂时关闭' }).click();
    await page.setViewportSize({ width: 1440, height: 1000 });
    const before = await (await request.get('/api/core/snapshot')).json() as WorkspaceView;
    expect(before.state.objects.filter(object => object.worldId === worldId)).toHaveLength(1);
    const candidate = tab().getByText('编辑并采纳建议', { exact: true }).last();
    await candidate.click();
    const editor = page.getByRole('dialog', { name: /编辑并采纳建议/ });
    await editor.getByRole('navigation').getByRole('button', { name: '潮塔', exact: true }).click();
    await expect(editor.getByLabel('条目名称').first()).toBeFocused();
    await editor.getByLabel('建议蓝图').fill('灯塔照亮整个星湾，春分换灯。');
    await editor.getByLabel('条目名称').first().fill('新月潮塔');
    await editor.getByLabel('字段值').first().fill('蓝');
    await editor.getByRole('button', { name: '移除此字段建议' }).last().click();
    await editor.getByRole('button', { name: '移除此条目及关联建议' }).last().click();
    await editor.getByLabel('关系名称').first().fill('夜间驻守');
    await editor.getByRole('button', { name: '移除此关系建议' }).last().click();
    await editor.getByRole('button', { name: '采纳并申请写入' }).click();
    const adoption = dock.locator('[data-task-id]').first();
    await expect(adoption.getByRole('heading', { name: '等待授权' })).toBeVisible();
    const adoptionId = await adoption.getAttribute('data-task-id');
    await adoption.getByRole('button', { name: '仅本次' }).click();
    await expect(tab().getByText('建议已采纳', { exact: true })).toBeVisible();
    await dock.getByRole('button', { name: '收起 AI' }).click();
    await expect(tab().getByRole('textbox', { name: '世界设定' })).toHaveValue('灯塔照亮整个星湾，春分换灯。');
    await tab().getByRole('button', { name: '展开关系图谱', exact: true }).click();
    await expect(tab().getByRole('region', { name: '关系图谱' })).toContainText('新月潮塔');
    await tab().getByRole('button', { name: '编辑 新月潮塔', exact: true }).click();
    const quickEntry = page.getByRole('dialog', { name: '编辑条目与关系' });
    await expect(quickEntry.getByLabel('灯色 第1项', { exact: true })).toHaveValue('蓝');
    await quickEntry.getByLabel('灯色 第1项', { exact: true }).fill('青');
    await quickEntry.getByRole('button', { name: '保存到草案' }).click();
    await tab().getByRole('button', { name: '确认创建', exact: true }).click();
    await expect(page).toHaveURL(/\/wiki\/index$/);
    await tab().getByRole('link', { name: '新月潮塔', exact: true }).click();
    await expect(tab().getByRole('heading', { name: '新月潮塔', exact: true })).toBeVisible();
    expect(recorded).toHaveLength(7);
    expect(recorded[2]?.messages.find(message => message.role === 'tool')?.content).toContain('手工填写的灯塔灵感');
    expect(recorded[2]?.messages.find(message => message.role === 'tool')?.content).toContain('灯塔只在新月开放。');
    expect(recorded[2]?.messages.find(message => message.role === 'tool')?.content).toContain('灰港的守卫叫阿岚。');
    expect(recorded[5]?.messages.at(-1)?.content).toContain('海雾守夜');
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
    expect(adoptedEntry.fields[adoptedField.id]).toEqual(['青']);

    await page.goto('/#create/draft');
    await tab().getByRole('textbox', { name: '世界名称' }).fill('只有旧稿的草案');
    await start.click();
    await upload.setInputFiles({
      name: '只存原件.md', mimeType: 'text/markdown', buffer: Buffer.from('先归档，再从原件构思。'),
    });
    await page.route('**/api/space/upload', route => route.abort(), { times: 1 });
    await materials.getByRole('button', { name: '仅保存草案' }).click();
    await expect(tab().getByRole('alert')).toContainText('已保存世界草案');
    const interrupted = await (await request.get('/api/core/snapshot')).json() as WorkspaceView;
    const draft = interrupted.state.objects.find(item => titleOf(interrupted.state, item) === '只有旧稿的草案')!;
    expect(interrupted.state.resources.filter(item => item.worldId === draft.id && item.path.includes('只存原件'))).toHaveLength(0);
    await page.route('**/api/core/commands', async route => {
      expect((await route.fetch()).ok()).toBe(true);
      await route.abort();
    }, { times: 1 });
    await tab().getByRole('button', { name: '核对并重试原保存' }).click();
    await expect(tab().getByRole('alert')).toContainText('保存结果待核对');
    await tab().getByRole('button', { name: '核对并重试原保存' }).click();
    await expect(page).toHaveURL(/#home\/drafts$/);
    const resumed = await (await request.get('/api/core/snapshot')).json() as WorkspaceView;
    expect(resumed.state.objects.filter(item => titleOf(resumed.state, item) === '只有旧稿的草案').map(item => item.id)).toEqual([draft.id]);
    expect(resumed.state.resources.filter(item => item.worldId === draft.id && item.path.includes('只存原件'))).toHaveLength(1);
    await tab().getByRole('link', { name: '只有旧稿的草案 继续草案', exact: true }).click();
    expect(recorded).toHaveLength(7);
    await start.click();
    await expect(materials.getByRole('list', { name: '已保存的材料' })).toContainText('只存原件.md');
    await nextStep.click();
    await launch.getByLabel('同时生成条目正文').uncheck();
    await launch.getByRole('button', { name: '仅生成建议' }).click();
    await dock.getByRole('button', { name: '仅本次', exact: true }).click();
    await expect(dock.getByText('蓝图建议已生成', { exact: true })).toBeVisible();
    expect(recorded[8]?.messages.find(message => message.role === 'tool')?.content).toContain('先归档，再从原件构思。');

    const reopenedDraftId = new URL(page.url()).hash.split('/')[1]!;
    const readCollaboration = async () => (await (await request.get('/api/agent/state')).json()) as CollaborationView;
    const beforeFull = await readCollaboration();
    const current = beforeFull.tasks.findLast(item => item.conversation?.worldId === reopenedDraftId)!;
    expect(current.conversation!.bodyEnabled).toBe(false);
    expect(current.conversation!.reply!.structure!.entries.every(e=>!e.body)).toBeTruthy();
    expect(recorded[8]!.messages[0]!.content).toContain('仅搭框架');
    expect(recorded[8]!.messages[0]!.content).not.toContain('资料充足的每个新条目');
    await modelTrigger.click();
    await quick.locator('summary').click();
    await quick.getByRole('combobox',{name:'协作创作参与度'}).click();
    await page.getByRole('option',{name:'允许补充与完善'}).click();
    await quick.getByRole('button',{name:'保存协作设置'}).click();
    await expect(quick.getByText('协作设置已保存。')).toBeVisible();
    await page.keyboard.press('Escape');
    await start.click();
    await nextStep.click();
    await launch.getByRole('button', { name: '全部授权' }).click();
    await expect.poll(async () => {
      const view = await readCollaboration();
      const task = view.tasks.findLast(item => item.conversation?.worldId === reopenedDraftId);
      return task && [task.id !== current.id, task.sessionId, task.status, task.fullWorldGrant];
    }).toEqual([true, current.sessionId, 'completed', true]);
    const worldNotes = tab().getByRole('textbox', { name: '世界设定' });
    await expect(worldNotes).toHaveValue('灯塔照亮整个星湾');
    await worldNotes.fill('手工改过的星塔。');
    await tab().getByRole('button', { name: '保存草案', exact: true }).click();
    await expect(tab().getByText('世界草案已保存', { exact: true })).toBeVisible();
    await dock.getByRole('textbox', { name: '向 AI 提问' }).fill('补充开放时段，春分夜才开放。');
    await dock.getByRole('button', { name: '发送给 AI' }).click();
    await expect(dock.getByText('已把开放时段补进现有雏形', { exact: true })).toBeVisible();
    await expect(worldNotes).toHaveValue('手工改过的星塔在春分夜开放。');
    await expect(questions).toHaveCount(0);
    expect(recorded.at(-1)?.messages.find(message => message.role === 'tool')?.content).toContain('手工改过的星塔。');
    expect(recorded.at(-1)?.messages[0]?.content).toContain('Phase: refine');
    await modelTrigger.click();
    await quick.getByRole('button',{name:'撤销授权'}).press('Enter');
    await expect(quick.getByRole('status')).toContainText('已撤销本世界的持续授权');
    await expect(quick.getByRole('button',{name:'撤销授权'})).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.goto('/#settings/model');
    const fullButton = logPanel.getByRole('button', { name: '下载完整开发日志' });
    const file = page.waitForEvent('download');
    await fullButton.click();
    const full = await file;
    expect(full.suggestedFilename()).toMatch(/^worldforge-agent-full-.*[.]json$/);
    const text = await readFile(await full.path(), 'utf8');
    const log = agentLogSchema.parse(JSON.parse(text));
    expect(log.mode).toBe('full');
    expect(text).not.toMatch(/fixture-not-a-real-secret|内部推理|never-forward-this-key/);
    expect(text).toContain('fixture-model');
    expect(text).toContain('补充开放时段');
    expect(text).toContain(longBasis);
    expect(text).toContain('已把开放时段补进现有雏形');
    const failed = log.runs.find(run => run.errorCode === 'MODEL_NETWORK');
    expect(failed?.details?.some(event => event.event === 'partial')).toBe(true);
    expect(log.runs.some(run => run.taskId === failed?.taskId && run.status === 'completed')).toBe(true);
    const last = log.runs.at(-1)!;
    expect(last.toolCalls).toBeGreaterThan(0);
    expect(last.details?.some(event => event.event === 'tool_result')).toBe(true);
    expect(log.tasks.some(task => task.id === last.taskId)).toBe(true);
    await page.route('**/api/agent/log', route => route.fulfill({ status: 503, json: { error: { message: '日志暂不可用' } } }));
    await fullButton.click();
    await expect(logPanel.getByRole('alert')).toHaveText('日志暂不可用');
    await expect(fullButton).toBeEnabled();
    await page.goto('/#create/draft');
    await page.goto('/#settings/prompts');
    await page.getByRole('textbox',{name:'任务目标'}).fill('只用于雾港的测试标记');
    await page.getByRole('button',{name:'保存此功能'}).click();
    await expect(page.getByText(/已保存到版本/)).toBeVisible();
    await page.goto('/#create/draft');
    await tab().getByRole('textbox',{name:'世界名称'}).fill('雾港纪事');
    await tab().getByRole('textbox',{name:'世界设定'}).fill('雾港每晚封港。守灯人敲完三声钟，最后一艘船才能离港。去年冬天，钟只响了两声，那艘船一直留到了春天。');
    await start.click();
    await nextStep.click();
    await expect(launch.getByLabel('同时生成条目正文')).toBeChecked();
    await launch.getByRole('button',{name:'仅生成建议'}).click();
    await dock.getByRole('button',{name:'仅本次',exact:true}).click();
    await tab().getByText('编辑并采纳建议',{exact:true}).first().click();
    const system=recorded.at(-1)!.messages.find(m=>m.role==='system')!.content;
    expect(system).toContain('只用于雾港的测试标记');
    expect(system).toContain('也先写一两句短正文');
    expect(system).toContain('只有名称或类别而没有任何可写事实');
    expect(system).not.toContain('For foundation, use suggest_blueprint');
    const fogTask=(await readCollaboration()).tasks.findLast(t=>t.conversation?.worldId===new URL(page.url()).hash.split('/')[1])!;
    const actual=await (await request.post('/api/prompts/task',{data:{taskId:fogTask.id}})).json();
    expect(actual.features['creation.foundation'].goal).toBe('只用于雾港的测试标记');
    expect(JSON.stringify(actual)).not.toContain('末船留到了春天');
    await expect(tab().getByLabel('待核实候选')).toContainText('「雾港」正文含改写或推测');
    const body=editor.getByRole('textbox',{name:'正文',exact:true}).first();
    await expect(body).toHaveValue(/末船留到了春天/);
    const edited='去年冬天只响了两声钟，末船留到了春天。手动核对。';
    await body.fill(edited);
    await editor.getByRole('button',{name:'采纳并申请写入'}).click();
    await dock.getByRole('button',{name:'仅本次',exact:true}).click();
    await expect(tab().getByText('建议已采纳',{exact:true})).toBeVisible();
    await tab().getByRole('button',{name:'确认创建',exact:true}).click();
    await tab().getByRole('link',{name:'雾港',exact:true}).click();
    await expect(tab()).toContainText(edited);
    await page.reload();
    await expect(tab()).toContainText(edited);
  } finally {
    beginPartial.resolve();
    disconnect.resolve();
    finishSuggestion.resolve();
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});
