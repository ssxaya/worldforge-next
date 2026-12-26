import { expect, test, type APIRequestContext } from '@playwright/test';
import { bodyRefs, command, encodeText, newObject, saveBody } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';
import {largeText} from './large-text.ts';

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

test('长字段和多端关系在大字号下可以展开和阅读',async({page,request},info)=>{
  const {world,person,guild,war,blank}=await archive(request);
  const name='沿岸烽塔历任守卫共同参加'.repeat(6);
  await commit(request,newObject(await state(request),world,name,'relation',[person,blank],[guild,war]).command);
  const field=crypto.randomUUID();
  await commit(request,command(await state(request),world,[
    {type:'definition.put',definition:{id:field,scope:world,name:'冬日守灯与海岸通行记录'.repeat(7),type:'text',constraints:{},marks:[]}},
    {type:'object.update',id:person,set:{[field]:['守灯人的冬日值班记录'.repeat(16)]}},
  ]));
  await page.goto(pageFor(world,'wiki',person));
  const current=tab(page);
  await expect(current.locator('.wiki-profile')).toContainText(name);
  await page.setViewportSize({width:480,height:580});
  const toggle=current.locator('.wiki-profile-toggle');
  if(await toggle.getAttribute('aria-expanded')!=='true') await toggle.press('Enter');
  const endpoints=current.locator('.wiki-profile').getByText(name,{exact:false}).first();
  await expect(endpoints).toBeVisible();
  await endpoints.scrollIntoViewIfNeeded();
  await largeText(current,info,'endpoints');
  await current.getByRole('tab',{name:'字段'}).click();
  await expect(current).toContainText('冬日守灯与海岸通行记录');
  await largeText(current,info,'fields');
});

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
  for (const [name, value] of [['失守次数','0'],['退役','否']] as const)
    await expect(panel.locator('dt').filter({ hasText: name }).locator('+ dd')).toHaveText(value);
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

test('同名章节定位、正文引用、预览与阅读位置', async ({ page, request },info) => {
  const {world, war, person} = await archive(request);
  const before = await state(request);
  const entry = before.objects.find(o => o.id === war)!;
  const ref = bodyRefs(before, entry)[0]!;
  const text = '伊莱恩在城外。\n\n## **冬日**\n\n~~~\n# 不是章节\n~~~\n\n' + '灯光照亮了海岸。'.repeat(2400)+'\n\n'
    + '## 冬日\n\n**伊莱恩**遇到[[' + person + '|守灯人]]。\n\n' + '海面结冰。\n\n'.repeat(26);
  await commit(request, saveBody(before, entry, text, ref.fieldId, ref.resource));
  await page.goto(pageFor(world, 'wiki', war));
  const current = tab(page);
  await current.getByRole('button', { name: /章节目录/ }).press('Enter');
  const chapters = current.getByRole('navigation', {name: '章节目录'}).getByRole('button');
  await expect(chapters).toHaveCount(2);
  await largeText(current,info,'long-body',chapters.last());
  await chapters.last().press('Enter');
  const headings = current.getByRole('heading', { name: '冬日' });
  await expect(headings.last()).toBeFocused();
  expect(await headings.first().getAttribute('id')).not.toBe(await headings.last().getAttribute('id'));
  const y = await current.evaluate(el => el.scrollTop);
  expect(y).toBeGreaterThan(400);
  const link = current.locator('.wiki-inline-link');
  await link.tap();
  await page.getByRole('button', {name: '关闭预览'}).tap();
  await link.press('ArrowDown');
  const preview = page.getByRole('complementary', { name: '条目悬停预览' });
  await expect(preview.getByRole('button', { name: '伊莱恩', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(link).toBeFocused();
  await expect(preview).toHaveCount(0);
  await current.getByRole('navigation', {name: '正文提及'}).getByRole('button').click();
  await expect(current.getByRole('heading', {name: '伊莱恩'})).toBeVisible();
  await page.goBack();
  await expect(current.getByRole('heading', {name: '第一次魔法战争'})).toBeVisible();
  await expect.poll(() => current.evaluate(el => el.scrollTop)).toBeGreaterThan(400);
  await current.locator('strong').getByText('伊莱恩').evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 350, clientY: 350 }));
  });
  await page.getByRole('menuitem', { name: '引用所选原文' }).press('Enter');
  const start = text.lastIndexOf('伊莱恩');
  await expect(page.getByRole('list', { name: '已引用的资料' })).toContainText('选段 ' + (start + 1) + '–' + (start + 3));
  await page.screenshot({path: 'test-results/wiki-reading/quote.png'});
});
