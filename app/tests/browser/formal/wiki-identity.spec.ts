import {expect} from '@playwright/test';
import {test,withAgent} from './agent-fixture.ts';
import {largeText} from './large-text.ts';
import {newObject,valuesFor} from '../../../client/wiki.ts';
import {commit,seedEntry,seedWorld,state} from './workbench-fixtures.ts';

test.use({ reducedMotion:'reduce',hasTouch:true });
for (const preview of [false,true]) test(preview?'引用人物，预览后解除关系':'主页仅解除关系并撤回，身份与端点不变',
 async ({page,request},testInfo)=>{
  const world=await seedWorld(request,'北境');
  const a=await seedEntry(request,world,'洛塔'),b=await seedEntry(request,world,'骑士团');
  const edge=newObject(await state(request),world,'隶属','relation',[a],[b]);
  await commit(request,edge.command);
  const revision=(await state(request)).revision;
  await withAgent(page,request,testInfo,world,a,preview,[
    ['search_wiki',{query:'隶属'}],
    ['propose_identity',{action:'identity',op:'unlink',targetId:edge.id,otherId:null,title:null,from:[],to:[],
      fields:[],redirects:[],basis:'user',reason:'仅解除关系'}],
  ],(preview?'先给我看建议，':'')+'仅解除隶属关系',async()=>{
    const proposal=page.getByRole('region',{name:'组合修改建议'});
    await expect(proposal).toContainText('洛塔 → 隶属 → 骑士团');
    if (preview) {
      await largeText(proposal,testInfo,'relation',proposal.getByRole('button',{name:'采纳 1 项'}));
      await page.setViewportSize({width:390,height:844});
      expect((await state(request)).revision).toBe(revision);
      await proposal.scrollIntoViewIfNeeded();
      await page.screenshot({path:testInfo.outputPath('preview.png')});
      await proposal.getByRole('button',{name:'采纳 1 项'}).tap();
    }
    await expect(proposal).toContainText('已写入 · 版本 '+(revision+1));
    const after=await state(request);
    expect(after.objects.some(o=>o.id===edge.id)).toBe(false);
    for(const id of [a,b]) expect(after.objects.some(o=>o.id===id)).toBe(true);
    await page.screenshot({path:testInfo.outputPath('written.png')});
    if(preview)return;
    await page.reload();
    const open=page.getByRole('button',{name:'AI',exact:true});
    await expect(open.or(proposal)).toBeVisible();
    if(await open.isVisible())await open.press('Enter');
    await proposal.getByRole('button',{name:'撤回本次操作'}).press('Enter');
    const dialog=page.getByRole('dialog');
    await dialog.getByText('确认恢复').click();
    await expect(dialog).toContainText('已恢复');
    const restored=await state(request),row=restored.objects.find(o=>o.id===edge.id)!;
    expect(valuesFor(restored,row,'source')).toEqual([{ref:a}]);
    expect(valuesFor(restored,row,'target')).toEqual([{ref:b}]);
    await page.screenshot({path:testInfo.outputPath('restored.png')});
  });
 });
