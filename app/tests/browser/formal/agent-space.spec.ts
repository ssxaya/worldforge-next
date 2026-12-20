import {expect} from '@playwright/test';
import {test,withAgent} from './agent-fixture.ts';
import {command,encodeText,newObject,resourceText} from '../../../client/wiki.ts';
import {commit,seedEntry,seedWorld,state} from './workbench-fixtures.ts';

test.use({reducedMotion:'reduce',hasTouch:true});
test('主页委托复制原件，打开新路径并核对版本',async({page,request},testInfo)=>{
  const world=await seedWorld(request,'航程'),person=await seedEntry(request,world,'伊莱恩');
  const id=crypto.randomUUID(),source='旧稿/日志.md',path='摘录/返航.md';
  const text='灯塔未亮，手灯引航。';
  await commit(request,command(await state(request),world,[{type:'resource.put',worldId:world,id,path:source,
    space:true,mime:'text/markdown',content:encodeText(text)}]));
  const revision=(await state(request)).revision;
  await withAgent(page,request,testInfo,world,person,false,[
    ['inspect_world',{area:'files',query:'日志',ids:[],offset:0}],
    ['propose_space',{action:'space',op:'copy',targetId:id,version:1,path,text:null,basis:'user',reason:'另存日志'}],
  ],'把空间文件'+source+'复制到'+path,async()=>{
    const region=page.getByRole('region',{name:'组合修改建议'});
    await expect(region).toContainText('已写入 · 版本 '+(revision+1));
    const after=await state(request);
    const copy=after.resources.find(f=>f.path===path)!;
    expect(copy.id).not.toBe(id);
    for(const key of [copy.id,id])expect(resourceText(after,key,1)).toBe(text);
    await region.getByRole('link',{name:'打开空间文件'}).click();
    await page.reload();
    await expect(page.getByText(text,{exact:false}).first()).toBeVisible();
    await page.screenshot({path:testInfo.outputPath('file.png')});
  });
});
test('当前人物追查历史并切换关系图，预览不落地',async({page,request},testInfo)=>{
  const world=await seedWorld(request,'灯塔'),person=await seedEntry(request,world,'伊莱恩'),event=await seedEntry(request,world,'返航');
  await commit(request,newObject(await state(request),world,'引航','relation',[person],[event]).command);
  const revision=(await state(request)).revision;
  await withAgent(page,request,testInfo,world,person,true,[
    ['inspect_world',{area:'history',query:'',ids:[person],offset:0}],
    ['inspect_world',{area:'graph',query:'',ids:[person],offset:0}],
  ],'追查伊莱恩的修订历史并聚焦关系图',async()=>{
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:/预览撤回修订/}).first().tap();
    const dialog=page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await page.screenshot({path:testInfo.outputPath('history.png')});
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'查看相关关系图'}).press('Enter');
    const close=page.getByRole('button',{name:'收起 AI'});
    if(await close.isVisible())await close.tap();
    await page.getByRole('button',{name:'显示全部关系'}).tap();
    expect((await state(request)).revision).toBe(revision);
    await page.screenshot({path:testInfo.outputPath('graph.png')});
  });
});

test('选择手灯引航，仅更新人物和事件，保留颂词、日志与留白',async({page,request},testInfo)=>{
  const world=await seedWorld(request,'返航'),field=crypto.randomUUID(),motive=crypto.randomUUID();
  await commit(request,command(await state(request),world,[field,motive].map((id,i)=>({type:'definition.put' as const,
    definition:{scope:world,id,name:i?'动机':'记述',type:'text' as const,marks:[],constraints:{}}}))));
  const add=async(name:string,value:string)=>{
    const item=newObject(await state(request),world,name,'entry',[],[],false,undefined,undefined,{[field]:[value]});
    await commit(request,item.command);return item.id;
  };
  const a=await add('伊莱恩','因点灯获勋'),b=await add('返航事件','灯塔未亮');
  const c=await add('官方颂词','她点亮了灯塔'),d=await add('返航日志','灯塔整夜未亮');
  const before=await state(request);
  const edit=(targetId:string,value:string)=>({action:'edit',targetId,title:null,aliasField:null,locations:[],bodies:[],
    fields:[{name:'记述',op:'set',values:[value]}]});
  const batch={action:'batch',targetId:null,basis:'user',reason:'保留不同叙述',fill:null,template:null,definition:null,identities:[]};
  await withAgent(page,request,testInfo,world,a,true,[
    ['search_wiki',{query:'返航事件'}],
    ['propose_batch',{...batch,edits:[edit(a,'提手灯引航，因点灯获勋')],mode:'append'}],
    ['propose_batch',{...batch,edits:[edit(b,'灯塔未亮，伊莱恩提手灯引航')],mode:'finish'}],
  ],'她提手灯引航。更新人物和返航事件，官方颂词、返航日志不改，动机留白。先看建议。',async()=>{
    const region=page.getByRole('region',{name:'组合修改建议'});
    await region.getByRole('button',{name:'采纳 2 项'}).tap();
    await expect(region).toContainText('已写入 · 版本 '+(before.revision+1));
    const after=await state(request);
    for(const id of [a,b]){
      const row=after.objects.find(o=>o.id===id)!;
      expect(row.fields[field]?.[0]).toContain('手灯');
      expect(row.fields[motive]).toBeUndefined();
    }
    for(const id of [c,d])expect(after.objects.find(o=>o.id===id)).toEqual(before.objects.find(o=>o.id===id));
    await page.screenshot({path:testInfo.outputPath('alternatives.png')});
  });
});
