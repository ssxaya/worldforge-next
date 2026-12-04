import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { articles, sampleWorld } from '../../../frontend/src/world.ts';
import { bodyRefs, newWorld, saveBody } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, state } from './workbench-fixtures.ts';

const reference = process.env.WORLDFORGE_DEMO_REFERENCE_URL;
const output = path.resolve('test-results/business-visual');
const states = ['home', 'wiki', 'docked', 'floating', 'directory'] as const;

test('captures the accepted workbench next to live API views using the same text', async ({ browser, request, baseURL }) => {
  test.skip(!reference, 'Independent accepted Demo reference required.');
  await mkdir(output, { recursive: true });
  const world = newWorld(await state(request), sampleWorld.name, sampleWorld.notes, undefined, 'created');
  await commit(request, world.command);
  const clock = await seedEntry(request, world.worldId, articles.clock.name);
  const greenhouse = await seedEntry(request, world.worldId, articles.greenhouse.name);
  const watch = await seedEntry(request, world.worldId, articles.watch.name);
  for (const [id, text] of [[clock, articles.clock.text], [greenhouse, articles.greenhouse.text], [watch, articles.watch.text]] as const) {
    const previous = await state(request);
    const object = previous.objects.find(item => item.id === id)!;
    const body = bodyRefs(previous, object)[0]!;
    const liveLink = articles.watch.name + '](#world/' + world.worldId + '/wiki/' + watch + ')';
    await commit(request, saveBody(previous, object, text.replace('夜巡会](#wiki/watch)', liveLink), body.fieldId, body.resource));
  }
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: width === 1440 ? 1000 : 844 }, reducedMotion: 'reduce' });
    try {
      for (const subject of states) {
        if (subject === 'directory' && width === 1440) continue;
        const demo = await context.newPage(), live = await context.newPage();
        const home = subject === 'home';
        await Promise.all([
          demo.goto(reference + (home ? '/' : '/#wiki/clock')),
          live.goto(baseURL! + pageFor(world.worldId, home ? 'home' : 'wiki', home ? 'worlds' : clock)),
        ]);
        for (const page of [demo, live]) {
          await expect(page.getByRole('heading', { name: home ? sampleWorld.name : articles.clock.name, exact: true })).toBeVisible();
          await page.evaluate(async () => { await document.fonts.ready; });
          if (home) await expect(page.getByText(sampleWorld.notes, { exact: true })).toBeVisible();
          else await expect(page.getByText('报时与校准', { exact: true })).toBeVisible();
          if (subject === 'directory') {
            await page.getByRole('button', { name: '打开Wiki 目录' }).click();
            await expect(page.getByRole('dialog', { name: 'Wiki 目录' })).toBeVisible();
          }
          if (subject === 'docked' || subject === 'floating') {
            await page.getByRole('button', { name: 'AI', exact: true }).click();
            const dock = page.getByRole('complementary', { name: 'AI 协作' });
            await expect(dock).toBeVisible();
            if (subject === 'floating') await dock.getByRole('button', { name: '浮动 AI 面板' }).click();
          }
        }
        const captures = await Promise.all([demo, live].map((page, index) =>
          page.screenshot({ path: path.join(output, `${width}-${subject}-${index ? 'live' : 'baseline'}.png`), animations: 'disabled' })));
        const pair = await live.evaluate(async buffers => {
          const images = await Promise.all(buffers.map(base64 => createImageBitmap(new Blob([
            Uint8Array.from(atob(base64), char => char.charCodeAt(0)),
          ], { type: 'image/png' }))));
          const canvas = document.createElement('canvas');
          canvas.width = innerWidth * 2;
          canvas.height = innerHeight;
          const ctx = canvas.getContext('2d')!;
          images.forEach((image, index) => ctx.drawImage(image, image.width * index, 0));
          return canvas.toDataURL('image/png').split(',')[1]!;
        }, captures.map(image => image.toString('base64')));
        await test.info().attach(`${width}-${subject}`, { body: Buffer.from(pair, 'base64'), contentType: 'image/png' });
        await writeFile(path.join(output, `${width}-${subject}-pair.png`), Buffer.from(pair, 'base64'));
        await Promise.all([demo.close(), live.close()]);
      }
    } finally { await context.close(); }
  }
});
