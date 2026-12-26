import {expect} from '@playwright/test';
import {test,withAgent} from './agent-fixture.ts';
import {commit,seedWorld,state} from './workbench-fixtures.ts';
import {spells} from '../../batch-fixture.ts';
import {largeText} from './large-text.ts';

test.use({reducedMotion:'reduce',hasTouch:true});
for(const count of [12,300])test('批量试算并重开 '+count+' 个法术',async({page,request},testInfo)=>{
  const world=await seedWorld(request,'术典');
  const {command,ids,dest,input}=spells(await state(request),world,count);
  await commit(request,command);
  const preview=count===12,revision=(await state(request)).revision;
  await withAgent(page,request,testInfo,world,ids[0]!,preview,[
    ['propose_batch',{...input,mode:'finish',basis:'user',reason:'仅填固定数字'}],
  ],(preview?'先给我看建议，':'')+'把名称以法术开头的条目的耗魔说明中的固定数字填入空的耗魔字段。',async()=>{
    const region=page.getByRole('region',{name:'组合修改建议'});
    await expect(region).toContainText((preview?8:300)+' 项修改',{timeout:30000});
    if(preview){
      await page.setViewportSize({width:390,height:844});
      await region.getByText('4 项保留原样').tap();
      await expect(region).toContainText('法术11 · 未填写');
      expect((await state(request)).revision).toBe(revision);
      await page.screenshot({path:testInfo.outputPath('exceptions.png')});
      await region.getByRole('button',{name:'采纳 8 项'}).press('Enter');
    }
    await expect(region).toContainText('已写入 · 版本 '+(revision+1),{timeout:30000});
    if(count===300)await largeText(region,testInfo,'batch');
    const after=await state(request);
    expect(after.objects.filter(o=>o.fields[dest])).toHaveLength(preview?8:300);
    expect(after.objects.find(o=>o.id===ids[0])?.fields[dest]).toEqual([0]);
    await page.reload();
    const open=page.getByRole('button',{name:'AI',exact:true});
    await expect(open.or(region)).toBeVisible();
    if(await open.isVisible())await open.press('Enter');
    await expect(region).toContainText('已写入 · 版本 '+(revision+1));
    await page.screenshot({path:testInfo.outputPath('reopened.png')});
  });
});
