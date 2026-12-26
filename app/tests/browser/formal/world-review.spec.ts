import {expect} from '@playwright/test';
import {test,withAgent} from './agent-fixture.ts';
import {largeText} from './large-text.ts';
import {command,encodeText} from '../../../client/wiki.ts';
import {commit,pageFor,seedEntry,seedWorld,state} from './workbench-fixtures.ts';

test.use({reducedMotion:'reduce',hasTouch:true});
for(const many of [true,false]) test(many?'20 份只等待 1 份，拒绝后保留 19 份':'空间原件核对额度耗尽，刷新后提高累计限额',async({page,request},testInfo)=>{
  const world=await seedWorld(request,'逐份查阅'),person=await seedEntry(request,world,'船主');
  const files=Array.from({length:many?20:4},(_,i)=>({type:'resource.put' as const,id:crypto.randomUUID(),
    worldId:world,path:'资料/航记'+i+'.md',space:true,mime:'text/markdown',content:encodeText('线索'+i)}));
  await commit(request,command(await state(request),world,files));
  if(many)expect((await request.post('/api/agent/actions',{data:{type:'protection.set',target:{kind:'resource',id:files[0]!.id},enabled:true,expectedVersion:0}})).ok()).toBe(true);
  const revision=(await state(request)).revision;
  const open=page.getByRole('button',{name:'AI',exact:true});
  const dock=page.getByRole('complementary',{name:'AI 协作'});
  await withAgent(page,request,testInfo,world,person,false,[],'逐份核对返航时间',async()=>{
    if(many){
      await expect(dock.getByText(/19 \/ 20 份已处理/).first()).toBeVisible({timeout:30000});
      await page.screenshot({path:testInfo.outputPath('waiting.png')});
      await dock.getByRole('button',{name:'不授权',exact:true}).click();
      await expect(dock.getByText(/排除 1 份/).first()).toBeVisible();
      await largeText(dock,testInfo,'excluded');
    }else{
      await expect(dock.getByText(/已用完累计调用额度/)).toBeVisible();
      await page.reload();
      await expect(open.or(dock)).toBeVisible();
      if(await open.isVisible())await open.press('Enter');
      await page.setViewportSize({width:390,height:844});
      await expect(page.getByLabel('任务累计调用上限')).toHaveValue('3');
      await page.screenshot({path:testInfo.outputPath('paused.png')});
      await page.getByLabel('任务累计调用上限').fill('4');
      await dock.getByRole('button',{name:'继续原任务'}).tap();
      await expect(dock.getByText(/4 \/ 4 份已处理/).first()).toBeVisible();
    }
    expect((await state(request)).revision).toBe(revision);
    await page.screenshot({path:testInfo.outputPath('final.png')});
  },async()=>{
    if(many){
      await page.getByRole('link',{name:'主页',exact:true}).first().click();
      await open.press('Enter');
    }else{
      await page.goto(pageFor(world,'space',files[0]!.id));
      await page.getByRole('button',{name:'引用整个文件'}).tap();
    }
    const pick=page.getByRole('button',{name:'引用文件',exact:true});
    await pick.click();
    await page.getByRole('button',{name:'逐份核对资料'}).press('Enter');
    if(!many){
      await page.getByLabel('累计调用上限').fill('3');
      await pick.click();
      await page.getByRole('button',{name:'空间',exact:true}).click();
      for (let i=1;i<4;i++) await page.getByText('资料/航记'+i+'.md · v1',{exact:true}).last().click();
      await page.keyboard.press('Escape');
    }else await page.getByRole('button',{name:'引用全部 20 份'}).click();
  });
});
