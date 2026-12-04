import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pageFor, seedEntry, seedWorld, tab } from './workbench-fixtures.ts';

const artifacts = path.resolve('test-results/wiki-layout');

for (const width of [960, 390, 320]) {
  test(`Wiki controls stay usable at ${width}px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: width === 960 ? 627 : 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mkdir(artifacts, { recursive: true });
    const world = await seedWorld(request, '远灯群岛');
    const current = () => tab(page);
    const capture = (name: string) => page.screenshot({ path: path.join(artifacts, `${width}-${name}.png`), animations: 'disabled' });
    const checkPageWidth = async () => {
      expect(await current().evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(await current().evaluate(element => element.clientWidth + 1));
    };

    await page.goto(pageFor(world, 'wiki', 'index'));
    const create = current().getByRole('button', { name: '新建条目' });
    const name = current().getByLabel('条目名称');
    await expect(name).toHaveCount(0);
    await expect(current().getByText('这个世界还没有 Wiki 条目。')).toBeVisible();
    await capture('empty');
    const folder = await seedEntry(request, world, '探索档案', true);
    const target = await seedEntry(request, world, '北岬航站');
    await page.reload();
    await expect(current().getByRole('link', { name: '北岬航站', exact: true })).toBeVisible();
    await capture('index');
    await create.press('Enter');
    await expect(name).toBeFocused();
    await name.fill('风帆公会');
    await current().getByLabel('初始位置').selectOption(folder);
    await checkPageWidth();
    await capture('create');
    await current().getByRole('button', { name: '取消', exact: true }).click();
    await expect(create).toBeFocused();
    await create.click();
    await name.fill('风帆公会');
    await current().getByRole('button', { name: '创建条目', exact: true }).click();
    await expect(current().getByRole('heading', { name: '风帆公会' })).toBeVisible();

    const activeTab = page.getByRole('tab', { name: '风帆公会', exact: true });
    const close = page.getByRole('button', { name: '关闭页签 风帆公会', exact: true });
    await page.keyboard.press('Tab');
    await activeTab.focus();
    await expect(activeTab).toHaveAttribute('aria-selected', 'true');
    expect(await activeTab.evaluate(element => {
      const shell = element.parentElement!;
      const dismiss = shell.querySelector<HTMLButtonElement>('.tab-dismiss')!;
      return { outline: getComputedStyle(shell).outlineStyle, includesClose: shell.getBoundingClientRect().right >= dismiss.getBoundingClientRect().right };
    })).toEqual({ outline: 'solid', includesClose: true });
    await expect(close).toBeVisible();
    await capture('tab-focus');

    await page.getByRole('button', { name: '编辑条目' }).click();
    await expect(current().getByRole('heading', { name: '编辑条目' })).toBeFocused();
    await current().getByRole('button', { name: '正文源码' }).click();
    await current().getByLabel('条目Markdown源码').fill('风帆公会负责维护群岛的海图。');
    await current().getByRole('button', { name: '阅读正文' }).click();
    await expect(current().getByText('风帆公会负责维护群岛的海图。')).toBeVisible();
    await checkPageWidth();
    await capture('editor');
    await page.getByRole('button', { name: '保存条目' }).click();
    await expect(page.getByRole('button', { name: '编辑条目' })).toBeFocused();

    await current().getByRole('tab', { name: '关系' }).click();
    await current().getByText('添加关系', { exact: true }).click();
    await current().locator('summary').filter({ hasText: '目录位置' }).click();
    await current().getByLabel('关系名称').fill('值守');
    await current().getByLabel('关系目标').selectOption(target);
    await current().getByLabel('添加到').selectOption(folder);
    await checkPageWidth();
    await capture('relations');
    await current().getByRole('button', { name: '添加位置' }).scrollIntoViewIfNeeded();
    await capture('positions');
    await current().getByRole('button', { name: '保存关系' }).click();
    await expect(current().getByLabel('关系名称')).toHaveValue('');
    await current().getByRole('button', { name: '添加位置' }).click();
    await expect(current().getByText('已添加位置，条目身份保持不变。')).toBeVisible();

    await page.getByRole('tab', { name: 'Wiki', exact: true }).click();
    await current().getByRole('link', { name: '字段定义', exact: true }).click();
    await current().getByRole('combobox', { name: '已有字段' }).press('Enter');
    await page.getByRole('option', { name: '名称 · 文本', exact: true }).click();
    await expect(current().getByRole('heading', { name: '编辑字段定义' })).toBeVisible();
    await current().getByRole('button', { name: '新建字段定义' }).click();
    await expect(current().getByLabel('字段定义名称')).toBeFocused();
    await current().getByLabel('字段定义名称').fill('巡航时段');
    await capture('definitions');
    await current().getByText('功能标记与约束', { exact: true }).click();
    const constraints = current().getByLabel('字段约束');
    await constraints.scrollIntoViewIfNeeded();
    await expect(constraints).toBeVisible();
    await checkPageWidth();
    await capture('definition-options');
    await current().getByRole('button', { name: '保存字段定义' }).click();
    await expect(current().getByText('字段定义已保存')).toBeVisible();
  });
}
