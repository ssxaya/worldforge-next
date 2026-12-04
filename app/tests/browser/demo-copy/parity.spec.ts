import { expect, test, type Browser, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const reference = process.env.WORLDFORGE_DEMO_REFERENCE_URL;
const output = path.resolve('test-results/mage-tower-demo-copy/screenshots');
const states = ['home', 'wiki', 'ai'] as const;

async function show(page: Page, origin: string, state: typeof states[number], copy = false) {
  await page.goto(origin + '/' + (copy ? '?demo=1' : '') + (state === 'home' ? '' : '#wiki/clock'));
  await expect(page.getByRole('heading', { name: state === 'home' ? '法师塔' : '星钟室', exact: true })).toBeVisible();
  if (state === 'ai') {
    await page.getByRole('button', { name: 'AI', exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'AI 协作' })).toBeVisible();
  }
  await page.evaluate(async () => { await document.fonts.ready; });
}

async function open(browser: Browser, width: number) {
  return browser.newContext({ viewport: { width, height: width === 1440 ? 1000 : 844 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
}

for (const width of [1440, 390]) {
  test(width + 'px runs the Demo tabs, directories and docked/floating AI', async ({ browser, baseURL }) => {
    for (const origin of [baseURL!, ...(reference ? [reference] : [])]) {
      const context = await open(browser, width);
      try {
        const page = await context.newPage();
        const apiRequests: string[] = [], errors: string[] = [];
        page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url()); });
        page.on('pageerror', error => errors.push(error.message));
        await show(page, origin, 'wiki', origin === baseURL);
        const tree = width === 1440 ? page.getByRole('complementary', { name: '功能目录' }) : page.getByRole('dialog', { name: 'Wiki 目录' });
        const expose = async () => {
          if (width === 390) await page.getByRole('button', { name: '打开Wiki 目录' }).click();
          await expect(tree).toBeVisible();
        };
        await expose();
        await tree.getByRole('link', { name: '露台温室' }).click();
        await expect(page.getByRole('heading', { name: '露台温室', exact: true })).toBeVisible();
        if (width === 390) await expect(tree).toBeHidden();
        await expose();
        await tree.getByRole('button', { name: '组织' }).click();
        await tree.getByRole('link', { name: '夜巡会' }).click();
        await expect(page.getByRole('heading', { name: '夜巡会', exact: true })).toBeVisible();
        const tabs = page.getByRole('tablist', { name: '打开的工作页签' });
        await tabs.getByRole('tab', { name: '星钟室' }).click();
        await expect(page.getByRole('heading', { name: '星钟室', exact: true })).toBeVisible();
        await expect(tabs.getByRole('tab', { name: '星钟室' })).toHaveAttribute('aria-selected', 'true');
        if (width === 1440) {
          const priorOrder = await tabs.getByRole('tab').allTextContents();
          await tabs.getByRole('tab', { name: '星钟室' }).press('Alt+Shift+ArrowRight');
          expect(await tabs.getByRole('tab').allTextContents()).not.toEqual(priorOrder);
        }
        const toggle = page.getByRole('button', { name: 'AI', exact: true });
        await toggle.click();
        const ai = page.getByRole('complementary', { name: 'AI 协作' });
        const input = ai.getByRole('textbox', { name: '向 AI 提问' });
        await input.fill('保留这条草稿');
        await ai.getByRole('button', { name: '浮动 AI 面板' }).click();
        await expect(ai).toHaveAttribute('data-floating', 'true');
        if (width === 1440) {
          const before = await ai.boundingBox();
          await ai.getByRole('heading', { name: 'AI 协作' }).press('ArrowLeft');
          await expect.poll(async () => (await ai.boundingBox())?.x).toBeLessThan(before!.x);
        }
        await expect(input).toHaveValue('保留这条草稿');
        await ai.getByRole('button', { name: '停靠 AI 面板' }).click();
        await expect(ai).not.toHaveAttribute('data-floating', 'true');
        await expect(input).toHaveValue('保留这条草稿');
        await ai.getByRole('button', { name: '收起 AI' }).click();
        await expect(toggle).toBeFocused();
        expect(apiRequests).toEqual([]);
        expect(errors).toEqual([]);
      } finally { await context.close(); }
    }
  });

  test(width + 'px matches the original Demo pixels', async ({ browser, baseURL }) => {
    test.skip(!reference, 'Set WORLDFORGE_DEMO_REFERENCE_URL to the independent Demo URL.');
    await mkdir(output, { recursive: true });
    const comparisons: { state: string; changedPixels: number; totalPixels: number }[] = [];
    for (const state of states) {
      const context = await open(browser, width);
      try {
        const demo = await context.newPage(), copy = await context.newPage();
        await show(demo, reference!, state);
        await show(copy, baseURL!, state, true);
        const [left, right] = await Promise.all([
          demo.screenshot({ path: path.join(output, width + '-' + state + '-demo.png'), animations: 'disabled' }),
          copy.screenshot({ path: path.join(output, width + '-' + state + '-copy.png'), animations: 'disabled' }),
        ]);
        const result = await copy.evaluate(async buffers => {
          async function image(base64: string) {
            const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
            return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          }
          const [first, second] = await Promise.all(buffers.map(image));
          if (!first || !second || first.width !== second.width || first.height !== second.height) throw new Error('Screenshot dimensions differ');
          const canvas = document.createElement('canvas');
          canvas.width = first.width * 2; canvas.height = first.height;
          const drawing = canvas.getContext('2d', { willReadFrequently: true })!;
          drawing.drawImage(first, 0, 0);
          drawing.drawImage(second, first.width, 0);
          const left = drawing.getImageData(0, 0, first.width, first.height).data;
          const right = drawing.getImageData(first.width, 0, second.width, second.height).data;
          let changedPixels = 0;
          for (let offset = 0; offset < left.length; offset += 4) {
            if (left[offset] !== right[offset] || left[offset + 1] !== right[offset + 1] || left[offset + 2] !== right[offset + 2] || left[offset + 3] !== right[offset + 3]) changedPixels++;
          }
          return { changedPixels, totalPixels: first.width * first.height, pair: canvas.toDataURL('image/png').split(',')[1]! };
        }, [left.toString('base64'), right.toString('base64')]);
        await writeFile(path.join(output, width + '-' + state + '-pair.png'), Buffer.from(result.pair, 'base64'));
        comparisons.push({ state, changedPixels: result.changedPixels, totalPixels: result.totalPixels });
      } finally { await context.close(); }
    }
    await writeFile(path.join(output, width + '-pixels.json'), JSON.stringify(comparisons, null, 2));
    expect(comparisons.map(state => state.changedPixels)).toEqual([0, 0, 0]);
  });
}
