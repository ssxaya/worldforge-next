import {expect,test} from '@playwright/test';
import {newWorld} from '../../../client/wiki.ts';
import {state,commit,pageFor,tab} from './workbench-fixtures.ts';

test('review saved batches requests local review without budget',async ({page,request},info)=>{
  const world=newWorld(await state(request),'中断稿','');
  await commit(request,world.command);
  const id=crypto.randomUUID(), sessionId=crypto.randomUUID();
  await page.route('**/api/agent/state',async route=>{
    const response=await route.fetch();
    const data=await response.json();
    data.sessions.push({id:sessionId,name:'构思',policy:data.defaults});
    data.tasks.push({id,sessionId,status:'interrupted',title:'整理',step:'已中断',version:7,hasSavedProposal:true,
      needed:[],reads:[],grants:[],conversation:{mode:'apply',phase:'foundation',materials:{mode:'quick',budget:30},
        worldId:world.worldId,quotes:[],prompt:'构思'}});
    await route.fulfill({response,json:data});
  });
  await page.route('**/api/agent/actions',route=>route.fulfill({status:409,json:{message:'模拟版本冲突'}}));
  await page.goto(pageFor(world.worldId,'create','draft'));
  await page.getByRole('button',{name:'AI',exact:true}).click();
  await expect(page.getByRole('button',{name:'继续原任务'})).toBeVisible();
  const card = page.locator('.assistant-task-state');
  await expect(card).toBeVisible();
  await card.screenshot({ path: info.outputPath('recovery.png'), animations: 'disabled' });
  await page.getByLabel('继续调用上限').fill('0');
  await expect(card.getByRole('button',{name:'继续原任务'})).toBeDisabled();
  await expect(card.getByRole('alert')).toContainText('3 到 10000');
  const sent=page.waitForRequest('**/api/agent/actions');
  await page.getByRole('button',{name:'结束生成并审阅已有候选'}).press('Enter');
  expect((await sent).postDataJSON()).toEqual({type:'task.resume',id,expectedVersion:7,reviewOnly:true});
});

test('partial apply result is editable, with no verified link for a paraphrase',async ({page,request})=>{
  const world=newWorld(await state(request),'核对稿','');
  await commit(request,world.command);
  const id=crypto.randomUUID();
  await page.route('**/api/agent/state',async route=>{
    const response=await route.fetch();
    const data=await response.json();
    data.tasks.push({id,sessionId:crypto.randomUUID(),status:'completed',title:'整理',needed:[],reads:[],grants:[],
      conversation:{mode:'apply',phase:'foundation',worldId:world.worldId,quotes:[],prompt:'构思',reply:{
        message:'候选',basedOnRevision:1,reviewNotes:['港口的引文需要核对。'],structure:{
          entries:[{key:'p',title:'港口',concept:'地点',basis:{kind:'candidate',excerpt:'模拟改写'}}],relations:[]}}}});
    await route.fulfill({response,json:data});
  });
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(pageFor(world.worldId,'create','draft'));
  const panel=tab(page).getByRole('region',{name:'AI 建议'});
  await expect(panel.getByRole('region',{name:'待核实候选'})).toContainText('尚未写入');
  await expect(panel.getByLabel('条目建议')).toContainText('引文未核实');
  await expect(panel.locator('a')).toHaveCount(0);
  await page.setViewportSize({width:390,height:820});
  const table = page.getByRole('table',{name:'本轮建议'});
  await table.getByRole('button',{name:'港口'}).press('Enter');
  await expect(page.getByRole('complementary',{name:'条目详情'})).toContainText('引文未核实');
  await page.getByRole('button',{name:'编辑并审阅',exact:true}).click();
  const editor = page.getByRole('dialog', { name: /编辑并采纳建议/ });
  await editor.getByLabel('条目名称').fill('新港');
  await expect(editor.getByLabel('条目名称')).toHaveValue('新港');
  await expect(editor.getByRole('button',{name:'采纳并申请写入'})).toBeEnabled();
  expect(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('complementary',{name:'条目详情'})).toContainText('新港');
  await page.getByRole('button',{name:'关闭详情'}).click();
  await panel.getByText('编辑并采纳建议',{exact:true}).press('Enter');
  await expect(editor.getByLabel('条目名称')).toHaveValue('新港');
  await page.keyboard.press('Escape');
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
});
