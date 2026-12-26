import {expect} from '@playwright/test';
import {test} from './agent-fixture.ts';
import {largeText} from './large-text.ts';
import { createServer } from 'node:http';
import { API } from '../../../contracts/api.ts';
import type { CollaborationView } from '../../../contracts/collaboration.ts';
import { command, encodeText } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';

test.use({ reducedMotion: 'reduce', hasTouch: true });
test('分三页查阅九个条目，区分手选、未查页与可定位原文', async ({ page, request }, testInfo) => {
  const world = await seedWorld(request, '港口名册');
  const entries = [];
  for (let i = 1; i <= 9; i++) entries.push(await seedEntry(request, world, '北岬0' + i));
  const source = crypto.randomUUID();
  await commit(request, command(await state(request), world, [{ type:'resource.put', id:source, worldId:world,
    path:'北岸档案/'.repeat(16)+'归港手记.md', mime:'text/markdown', content:encodeText('北岬09 在秋季归港。') }]));
  const revision = (await state(request)).revision;
  const query = (offset: number) => ['query_wiki', { query:'北岬', id:null, fields:[], locationId:null,
    relation:null, source:null, offset, detailOffset:null }] as const;
  const calls = [query(0), query(4), query(8), null, query(0),
    ['query_text', { query:'北岬09', mode:'mention', offset:0, resourceId:source, version:1 }], null] as const;
  let turn = 0;
  const provider = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume request */ }
    const next = calls[turn++];
    const delta = next ? { tool_calls: [{ id: 'call' + turn, function: { name: next[0], arguments: JSON.stringify(next[1]) } }] }
      : { content: turn === 4 ? '北岬名册查阅完毕。' : '已查第一批及手记。' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: next ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  try {
    const address = provider.address();
    if (!address || typeof address === 'string') throw new Error('Missing port');
    const previous = await (await request.get('/api/agent/model')).json();
    expect((await request.put('/api/agent/model', { data: { provider:'custom', baseUrl:'http://127.0.0.1:' + address.port,
      model:'wiki-query-test', noApiKey:true, expectedRevision:previous.revision } })).ok()).toBe(true);
    const view = async () => await (await request.get(API.collaboration)).json() as CollaborationView;
    expect((await request.post('/api/agent/actions', { data: { type:'policy.update', expectedVersion:(await view()).defaults.version,
      policy:{ configured:true, initiative:'advance', contribution:'organize',
        permissions:{ read:'allow', create:'deny', modify:'deny', delete:'deny', save:'deny', apply:'deny' } } } })).ok()).toBe(true);
    await page.goto(pageFor(world, 'wiki', entries[0]!));
    await page.getByRole('link', { name:'主页', exact:true }).first().click();
    await page.getByRole('button', { name:'AI', exact:true }).click();
    const input = page.getByLabel('向 AI 提问');
    await input.fill('查一下北岬开头的全部条目');
    await expect(page.getByRole('button', { name:'发送给 AI' })).toBeEnabled();
    await page.screenshot({ path:testInfo.outputPath('before.png') });
    await input.press('Enter');
    const first = page.locator('.chat-result').first();
    await expect(first).toContainText('北岬名册查阅完毕。');
    await first.locator('summary').filter({ hasText:'查阅范围' }).press('Enter');
    await expect(first).toContainText('3 页');
    await expect(first).not.toContainText('还有未查');
    await first.locator('summary').filter({ hasText:'助手查阅的条目' }).press('Enter');
    const target = first.getByRole('link', { name:'北岬09 · v1' });
    await expect(target).toHaveAttribute('href', pageFor(world,'wiki',entries[8]!).slice(1));
    await target.scrollIntoViewIfNeeded();
    await page.screenshot({ path:testInfo.outputPath('third-page.png') });
    await target.press('Enter');
    await expect(tab(page).getByRole('heading', { name:'北岬09' })).toBeVisible();
    await page.getByRole('button', { name:'引用当前条目' }).tap();
    await input.fill('帮我查第一批，再查归港手记里的文字提及');
    await input.press('Enter');
    const second = page.locator('.chat-result').nth(1);
    await expect(second).toContainText('已查第一批及手记。');
    await expect(page.getByText('本轮引用 · 1 个条目')).toBeVisible();
    await page.setViewportSize({ width:390, height:844 });
    await second.locator('summary').filter({ hasText:'查阅范围' }).tap();
    await expect(second).toContainText('还有未查');
    await expect(second).toContainText('文字提及');
    await expect(second.getByRole('link', { name:/北岬09 · v1/ })).toHaveCount(0);
    const evidence = second.getByRole('list', { name:'原文证据' });
    await expect(evidence.locator('blockquote')).toHaveText('北岬09');
    await evidence.scrollIntoViewIfNeeded();
    expect(await second.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path:testInfo.outputPath('partial.png') });
    await largeText(second,testInfo,'evidence',evidence.getByRole('link',{name:/归港手记.md · v1/}));
    await evidence.getByRole('link', { name:/归港手记.md · v1/ }).tap();
    await expect(tab(page).locator('mark')).toContainText('北岬09');
    await page.setViewportSize({ width:1440,height:900 });
    await page.reload();
    await page.getByRole('button', { name:'AI',exact:true }).click();
    await expect(second).toContainText('还有未查');
    expect(turn).toBe(7);
    expect((await state(request)).revision).toBe(revision);
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});
