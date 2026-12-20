import { test as base,expect, type APIRequestContext,type Page,type TestInfo } from '@playwright/test';
import { createServer } from 'node:http';
import { API } from '../../../contracts/api.ts';
import type { CollaborationView } from '../../../contracts/collaboration.ts';
import {pageFor} from './workbench-fixtures.ts';
export async function withAgent(page:Page,request:APIRequestContext,testInfo:TestInfo,world:string,id:string,preview:boolean,
  calls:readonly (readonly [string,unknown])[],prompt:string,verify:()=>Promise<void>,setup?:()=>Promise<void>) {
    let turn = 0;
    const provider = createServer(async (req,res) => {
      for await (const _chunk of req) { /* consume request */ }
      const next = calls[turn++];
      const delta = next ? {tool_calls:[{id:'call'+turn,function:{name:next[0],arguments:JSON.stringify(next[1])}}]} :
        {content:'已准备修改。'};
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.end('data: '+JSON.stringify({choices:[{delta,finish_reason:next ? 'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
    });
    await new Promise<void>(resolve => provider.listen(0,'127.0.0.1',resolve));
    try {
      const address = provider.address();
      if (!address || typeof address === 'string') throw new Error('Missing port');
      const previous = await (await request.get('/api/agent/model')).json();
      expect((await request.put('/api/agent/model',{data:{provider:'custom',baseUrl:'http://127.0.0.1:'+address.port,
        model:'edit-test',apiKey:'fixture-key',expectedRevision:previous.revision}})).ok()).toBe(true);
      const current = await (await request.get(API.collaboration)).json() as CollaborationView;
      expect((await request.post('/api/agent/actions',{data:{type:'policy.update',expectedVersion:current.defaults.version,
        policy:{configured:true,initiative:'respond',contribution:'organize',permissions:{read:'allow',create:'allow',
          modify:'allow',delete:'allow',save:'allow',apply:'allow'}}}})).ok()).toBe(true);
      await page.goto(pageFor(world,'wiki',id));
      if (setup) await setup();
      else if (preview) await page.getByRole('button',{name:'引用当前条目'}).tap();
      else {
        await page.getByRole('link',{name:'主页',exact:true}).first().click();
        await page.getByRole('button',{name:'AI',exact:true}).press('Enter');
      }
      const input = page.getByLabel('向 AI 提问');
      await input.fill(prompt);
      await expect(page.getByRole('button',{name:'发送给 AI'})).toBeEnabled();
      await page.screenshot({path:testInfo.outputPath('before.png')});
      await input.press('Enter');
      await verify();
    } finally {
      provider.closeAllConnections();
      await new Promise<void>(resolve => provider.close(() => resolve()));
    }
}

// The business suite shares a disposable database. A deny or allow setting in
// one world must not become the default for subsequent, unrelated scenarios.
export const test=base.extend<{restorePolicy:void}>({
  restorePolicy:[async({request},use)=>{
    const view=async()=>await (await request.get(API.collaboration)).json() as CollaborationView;
    const {version,...policy}=(await view()).defaults;
    try { await use(); }
    finally {
      const current=(await view()).defaults;
      if(current.version!==version){
        const restore=await request.post('/api/agent/actions',{data:{type:'policy.update',expectedVersion:current.version,
          policy:{...policy,configured:true}}});
        expect(restore.ok()).toBe(true);
      }
    }
  },{auto:true}],
});
