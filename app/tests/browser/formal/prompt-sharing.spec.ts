import {expect, test} from '@playwright/test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {PromptState} from '../../../contracts/prompts.ts';

// A separate origin, API, SQLite database and prompt directory for the recipient.
async function recipient(dataDir:string) {
  const {preview}=await import('vite');
  const {createApplication}:typeof import('../../../backend/server/http.ts')=
    await import(pathToFileURL(join(process.cwd(),'dist/api/backend/server/http.js')).href);
  const app=await createApplication({dataDir});
  try {
    await new Promise<void>(resolve=>app.server.listen(0,'127.0.0.1',resolve));
    const api=app.server.address();
    if(!api||typeof api==='string') throw Error('缺少测试端口');
    const web=await preview({configFile:false,build:{outDir:'dist/web'},preview:{
      host:'127.0.0.1',port:0,open:false,proxy:{'/api':{target:'http://127.0.0.1:'+api.port,changeOrigin:false}},
    }});
    const address=web.httpServer.address();
    if(!address||typeof address==='string') {await web.close();throw Error('缺少网页端口');}
    return {url:'http://127.0.0.1:'+address.port,async close(){await web.close();await app.close();}};
  }catch(e){await app.close();throw e;}
}

test('两套临时服务之间分享配置，预览可取消，冲突后只合并所选功能并能回退',async({page,browser,request},info)=>{
  const dataDir=await mkdtemp(join(tmpdir(),'wf-receive-'));
  const target=await recipient(dataDir);
  const other=await browser.newPage({baseURL:target.url,viewport:{width:320,height:270},reducedMotion:'reduce'});
  const original:PromptState=await (await request.get('/api/prompts')).json();
  const key='creation.foundation';
  const read=async():Promise<PromptState>=>await (await other.request.get('/api/prompts')).json();
  const marker='雾港全部章节共用的记事要求'+'LongUnbrokenPrompt'.repeat(25);
  try {
    const before=await read();
    await page.goto('/#settings/prompts');
    const goal=page.getByRole('textbox',{name:'任务目标'});
    await goal.fill(marker);
    await page.getByRole('button',{name:'保存此功能'}).click();
    await expect(page.getByText(/已保存到版本/)).toBeVisible();
    await page.reload();
    await expect(goal).toHaveValue(marker);
    await page.getByText('导出提示词',{exact:true}).click();
    await page.getByRole('checkbox',{name:'设定检查',exact:true}).check();
    const ready=page.waitForEvent('download');
    await page.getByRole('button',{name:'下载所选功能'}).click();
    const download=await ready;
    const buffer=await readFile(await download.path());
    const bundle=JSON.parse(buffer.toString());
    expect(bundle).toEqual({formatVersion:1,features:{
      [key]:{...original.active!.features[key],goal:marker},'check.compare':original.active!.features['check.compare'],
    }});
    await other.goto('/#settings/prompts');
    const imported=other.getByRole('textbox',{name:'任务目标'});
    await expect(imported).toHaveValue(String(before.active!.features[key]!.goal));
    const upload=async()=>{
      await other.getByLabel('导入提示词文件').setInputFiles({name:download.suggestedFilename(),mimeType:'application/json',buffer});
      await expect(other.getByText('导入预览')).toBeVisible();
    };
    await upload();
    await other.getByRole('button',{name:'取消导入'}).press('Enter');
    await expect(imported).toBeVisible();
    expect((await read()).token).toBe(before.token);
    await upload();
    await other.getByText('世界构思 · 首次构思 · 变更对照').click();
    const diff=other.locator('details.prompt-copy[open]').filter({hasText:marker});
    await expect(diff).toBeVisible();
    for(const dark of [true,false]){
      await other.evaluate(d=>document.documentElement.classList.toggle('dark',d),dark);
      await diff.getByText(marker,{exact:false}).last().scrollIntoViewIfNeeded();
      expect(await diff.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
      await other.screenshot({path:info.outputPath('import-'+dark+'.png')});
    }
    await other.getByRole('checkbox',{name:'世界构思 · 首次构思'}).check();
    const compare={...before.active!.features['check.compare'],goal:'本地已有的设定检查要求'};
    const update=await other.request.put('/api/prompts',{data:{token:before.token,changes:{'check.compare':compare}}});
    expect(update.ok()).toBeTruthy();
    const merge=other.getByRole('button',{name:'确认合并'});
    await merge.click();
    await expect(other.getByText('磁盘最新值')).toBeVisible();
    await other.getByRole('button',{name:/保留草稿/}).click();
    await merge.click();
    await expect(imported).toHaveValue(marker);
    await other.reload();
    await expect(imported).toHaveValue(marker);
    const disk=JSON.parse(await readFile(join(dataDir,'prompts.json'),'utf8'));
    expect(disk.features).toEqual({...before.active!.features,[key]:bundle.features[key],'check.compare':compare});
    await other.getByRole('button',{name:'取回此功能上版'}).click();
    await other.getByRole('button',{name:'保存此功能'}).click();
    await expect(other.getByText(/已保存到版本/)).toBeVisible();
    expect((await read()).active!.features).toEqual({...before.active!.features,'check.compare':compare});
    await page.reload();
    await expect(goal).toHaveValue(marker);
    await other.getByRole('combobox',{name:'功能'}).click();
    await other.getByRole('option',{name:'构思通用要求',exact:true}).click();
    const params=other.getByText(/保留参数.*initiative/);
    for(const dark of [false,true]){
      await other.evaluate(d=>document.documentElement.classList.toggle('dark',d),dark);
      await params.scrollIntoViewIfNeeded();
      await expect(params).toBeInViewport({ratio:0.95});
      expect(await params.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
      await other.screenshot({path:info.outputPath('param-'+dark+'.png')});
    }
  }finally{
    await other.close();
    await target.close();
    await rm(dataDir,{recursive:true,force:true});
    const source:PromptState=await (await request.get('/api/prompts')).json();
    if(source.active?.features[key]?.goal===marker)
      expect((await request.put('/api/prompts',{data:{token:source.token,changes:{[key]:original.active!.features[key]}}})).ok()).toBeTruthy();
  }
});
