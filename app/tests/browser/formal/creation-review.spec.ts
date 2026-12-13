import {expect,test} from '@playwright/test';
import {newWorld} from '../../../client/wiki.ts';
import {state,commit,pageFor,tab} from './workbench-fixtures.ts';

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
  await panel.getByText('编辑并采纳建议',{exact:true}).press('Enter');
  await panel.getByLabel('条目名称').fill('新港');
  await expect(panel.getByLabel('条目名称')).toHaveValue('新港');
  await expect(panel.getByRole('button',{name:'采纳并申请写入'})).toBeEnabled();
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
});
