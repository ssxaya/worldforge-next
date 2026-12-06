import { expect, test, type Locator } from '@playwright/test';
import { newObject } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, seedWorld, state } from './workbench-fixtures.ts';

async function coordinates(card: Locator) {
  const rect = await card.boundingBox();
  if (!rect) throw new Error('Graph card was not visible');
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

test('draft graph drags entries and relations, keeps arrow endpoints and remembers the layout', async ({ page, request }) => {
  const world = await seedWorld(request, '拖动布局');
  const source = await seedEntry(request, world, '观星人');
  const target = await seedEntry(request, world, '星塔');
  await commit(request, newObject(await state(request), world, '值守', 'relation', [source], [target]).command);
  const revision = (await state(request)).revision;
  await page.goto(pageFor(world, 'create', 'draft'));
  const graph = page.getByRole('region', { name: '条目关系图' });
  const entry = graph.getByRole('button', { name: '编辑 观星人', exact: true });
  const edge = graph.getByRole('button', { name: '编辑关系 值守：观星人 → 星塔', exact: true });
  const card = entry.locator('[data-graph-card]');
  const label = edge.locator('text.draft-graph-edge-label');
  const handle = edge.locator('foreignObject');
  const branch = edge.locator('path.draft-graph-line').first();
  await expect(edge).toBeVisible();
  await expect(graph).toHaveCSS('border-top-width', '0px');
  await expect(edge.locator('rect')).toHaveCount(0);
  const labelLayout = await edge.evaluate(element => {
    const [source, target] = element.querySelectorAll<SVGPathElement>('.draft-graph-line');
    const label = element.querySelector<SVGTextElement>('.draft-graph-edge-label')!;
    const hub = source!.getPointAtLength(source!.getTotalLength());
    const start = target!.getPointAtLength(0);
    return { joined: Math.hypot(hub.x - start.x, hub.y - start.y) < 0.5,
      beside: Math.abs(hub.x - label.x.baseVal[0]!.value) < 0.5 && hub.y > label.y.baseVal[0]!.value };
  });
  expect(labelLayout).toEqual({ joined: true, beside: true });
  const startX = await card.getAttribute('x');
  const startPath = await branch.getAttribute('d');
  const start = await coordinates(card);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 49, start.y + 20, { steps: 5 });
  await expect(card).not.toHaveAttribute('x', startX!);
  await expect(branch).not.toHaveAttribute('d', startPath!);
  const dots = graph.locator('[data-slot="draft-graph-moving-dots"] circle');
  expect(await dots.count()).toBeGreaterThan(0);
  expect(await dots.evaluateAll(items => items.some(dot => Number(dot.getAttribute('r')) > 1))).toBe(true);
  await page.mouse.up();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(dots).toHaveCount(0);
  const relationPath = await branch.getAttribute('d');
  const relationStart = await coordinates(handle);
  await page.mouse.move(relationStart.x, relationStart.y);
  await page.mouse.down();
  await page.mouse.move(relationStart.x - 21, relationStart.y + 27, { steps: 5 });
  await page.mouse.up();
  await expect(branch).not.toHaveAttribute('d', relationPath!);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const droppedX = await label.getAttribute('x');
  await edge.press('Alt+ArrowRight');
  await expect(label).not.toHaveAttribute('x', droppedX!);
  const movedX = await card.getAttribute('x');
  const movedLabelX = await label.getAttribute('x');
  const moved = await coordinates(card);
  await page.mouse.move(moved.x, moved.y);
  await page.mouse.down();
  await page.mouse.move(moved.x - 22, moved.y + 8);
  await expect(card).not.toHaveAttribute('x', movedX!);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(card).toHaveAttribute('x', movedX!);
  await page.reload();
  await expect(card).toHaveAttribute('x', movedX!);
  await expect(label).toHaveAttribute('x', movedLabelX!);
  const button = await coordinates(handle);
  await page.mouse.click(button.x, button.y);
  const dialog = page.getByRole('dialog', { name: '编辑条目与关系' });
  await expect(dialog.getByRole('combobox', { name: '起点' })).toHaveText('观星人');
  await expect(dialog.getByRole('combobox', { name: '终点' })).toHaveText('星塔');
  await expect(dialog.locator('[data-slot="dialog-footer"]')).toHaveCSS('border-top-width', '0px');
  expect((await state(request)).revision).toBe(revision);
});

test('touch dragging works in a narrow graph with reduced motion', async ({ browser, baseURL, request }) => {
  const world = await seedWorld(request, '触屏布局');
  await seedEntry(request, world, '流星');
  const context = await browser.newContext({ baseURL, hasTouch: true, reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await page.goto(pageFor(world, 'create', 'draft'));
    const graph = page.getByRole('region', { name: '条目关系图' });
    const card = graph.getByRole('button', { name: '编辑 流星', exact: true }).locator('[data-graph-card]');
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    const point = await coordinates(card);
    const startX = await card.getAttribute('x');
    const protocol = await context.newCDPSession(page);
    await protocol.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await protocol.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x + 43, y: point.y }] });
    await expect(card).not.toHaveAttribute('x', startX!);
    await expect(graph.locator('[data-slot="draft-graph-moving-dots"]')).toHaveCount(0);
    await protocol.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally { await context.close(); }
});
