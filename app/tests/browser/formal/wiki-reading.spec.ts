import { expect, test, type APIRequestContext } from '@playwright/test';
import { command, encodeText, newObject } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';

test.use({ reducedMotion: 'reduce', hasTouch: true });
async function archive(request: APIRequestContext) {
  const world = await seedWorld(request, '雾海档案');
  const [role, kind, alias, count, retired] = Array.from({ length: 5 }, () => crypto.randomUUID()) as [string,string,string,string,string];
  await commit(request, command(await state(request), world, [role, kind, alias, count, retired].map((id, i) => ({
    type: 'definition.put', definition: { id, scope: world, name: ['职务','类别','别名','失守次数','退役'][i]!,
      type: i === 3 ? 'number' : i === 4 ? 'boolean' : 'text', constraints: {}, marks: i === 1 ? ['classification'] : [] },
  }))));
  async function entry(title: string, text: string, fields: Record<string, unknown[]>) {
    const result = newObject(await state(request), world, title, 'entry', [], [], false, undefined, undefined, fields);
    for (const change of result.command.changes) if (change.type === 'resource.put') change.content = encodeText(text);
    await commit(request, result.command);
    return result.id;
  }
  const guild = await entry('灰烬骑士团', '灰烬骑士团驻守雾海北岸。每年入冬前，骑士们会沿海崖点亮十二座烽塔。\n\n## 起源\n\n最早的成员是为渔船引路的守灯人。', { [kind]: ['组织'], [alias]: ['守灯人'] });
  const war = await entry('第一次魔法战争', '伊莱恩守在北境。\n\n## 冬日\n\n入夜后，伊莱恩点起了灯。', { [kind]: ['事件'] });
  const person = await entry('伊莱恩', '伊莱恩是灰烬骑士团的先锋。她在[[' + war + '|第一次魔法战争]]中守住了北境最后一座灯塔。\n\n> 海雾遮住群山的时候，回家的人会寻找灯光。\n\n## 战时经历\n\n档案写着 1221 年。伊莱恩于 1221 年加入灰烬骑士团，担任先锋。\n\n入冬后，海峡封冻。她带着最后三名守灯人穿过冰面，把备用的灯油送到北岬。\n\n## 战后生活\n\n战后，她回到雾海，为魔法协会绘制北岸的航线图。', {
    [kind]: ['人物'], [role]: ['先锋'], [alias]: ['北岬之灯','守夜人'], [count]: [0], [retired]: [false],
  });
  const blank = await seedEntry(request, world, '未命名档案');
  for (const name of ['隶属于','受训于']) await commit(request, newObject(await state(request), world, name, 'relation', [person], [guild]).command);
  return { world, guild, war, person, blank };
}

test('百科阅读与关系方向', async ({ page, request }) => {
  const { world, person, guild, blank } = await archive(request);
  const current = tab(page);
  for (const [key, id] of Object.entries({ person, guild, blank })) {
    await page.goto(pageFor(world, 'wiki', id));
    await expect(current.getByRole('heading', { name: key === 'person' ? '伊莱恩' : key === 'guild' ? '灰烬骑士团' : '未命名档案' })).toBeVisible();
    await expect(current.locator('.workbench-entry-body')).toContainText(key === 'blank' ? '撰写正文' : '灰烬骑士团');
    const profile = current.locator('.wiki-profile');
    if (key === 'blank') await expect(profile).toHaveCount(0);
    else {
      await expect(profile).toContainText('伊莱恩 → 隶属于 → 灰烬骑士团');
      await expect(profile).toContainText('伊莱恩 → 受训于 → 灰烬骑士团');
      await expect(profile).not.toContainText('魔法协会');
    }
    await page.screenshot({ path: 'test-results/wiki-reading/' + key + '.png' });
  }
  await page.goto(pageFor(world, 'wiki', person));
  const panel = current.locator('.wiki-profile');
  await expect(panel).toContainText('北岬之灯、守夜人');
  await expect(panel).toContainText('失守次数0退役否');
  await panel.getByRole('link', { name: '灰烬骑士团' }).first().click();
  await expect(current.getByRole('heading', { name: '灰烬骑士团' })).toBeVisible();
  await panel.getByRole('link', { name: '伊莱恩' }).first().click();
  await expect(panel).toContainText('职务先锋');
  await page.getByRole('button', { name: '引用当前条目' }).tap();
  await expect(panel.locator('.wiki-profile-toggle')).toBeVisible();
  await page.getByRole('button', { name: '收起 AI' }).click();
  for (const width of [960,390,320]) {
    await page.setViewportSize({ width, height: 850 });
    const toggle = panel.locator('.wiki-profile-toggle');
    if (await toggle.isVisible()) await toggle.press('Enter');
    await expect(panel.getByText('先锋')).toBeVisible();
    expect(await current.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: 'test-results/wiki-reading/' + width + '.png' });
    if (await toggle.isVisible()) await toggle.tap();
    await current.getByRole('tab', { name: '关系' }).tap();
    await expect(current.getByRole('link', { name: '查看修改历史' })).toBeVisible();
    await current.getByRole('tab', { name: '正文' }).tap();
  }
});

test('取消、保存与冲突时的资料栏及输入', async ({ page, request }) => {
  const {world, person} = await archive(request);
  await page.goto(pageFor(world, 'wiki', person));
  const edit = page.getByRole('button', { name: '编辑条目' });
  const input = tab(page).getByLabel('职务 第1项');
  const panel = tab(page).locator('.wiki-profile');
  await edit.click();
  await input.fill('斥候');
  page.once('dialog', d => d.accept());
  await page.getByText('取消编辑').click();
  await expect(panel).toContainText('先锋');
  await edit.click();
  await input.fill('斥候');
  await page.getByText('保存条目').click();
  await expect(panel).toContainText('斥候');
  await edit.click();
  await input.fill('队长');
  await seedEntry(request, world, '并发更新');
  await page.getByText('保存条目').click();
  await expect(tab(page).getByRole('alert')).toContainText('输入均已保留');
  await expect(input).toHaveValue('队长');
});
