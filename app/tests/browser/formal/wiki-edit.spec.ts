import {expect} from '@playwright/test';
import {test} from './agent-fixture.ts';
import { createServer } from 'node:http';
import { API } from '../../../contracts/api.ts';
import type { CollaborationView } from '../../../contracts/collaboration.ts';
import { bodyRefs, command, locationsOf, newObject, resourceText, saveBody, titleOf } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, seedWorld, state, tab } from './workbench-fixtures.ts';

test.use({ reducedMotion: 'reduce', hasTouch: true });
for (const preview of [false, true]) test(preview ? '引用条目，退回所选项并仅采纳年龄' : '主页委托组合修改，恢复年龄时保留改名和正文',
  async ({ page, request }, testInfo) => {
    const world = await seedWorld(request,'雾海档案');
    const port = await seedEntry(request,world,'渡口',true);
    const cape = await seedEntry(request,world,'北岬',true);
    const age = crypto.randomUUID(), alias = crypto.randomUUID(), retired = crypto.randomUUID();
    await commit(request, command(await state(request),world,[
      { type:'definition.put',definition:{ id:age,name:'年龄',scope:world,type:'number',marks:[],constraints:{ min:0,max:100 } } },
      { type:'definition.put',definition:{ id:alias,name:'别名',scope:world,type:'text',marks:[],constraints:{} } },
      { type:'definition.put',definition:{ id:retired,name:'退役',scope:world,type:'boolean',marks:[],constraints:{} } },
    ]));
    const entry = newObject(await state(request),world,'洛塔','entry',[],[],false,port,undefined,{ [age]:[21],[retired]:[true] });
    await commit(request,entry.command);
    const saved = await state(request);
    const row = saved.objects.find(o => o.id === entry.id)!;
    const ref = bodyRefs(saved,row)[0]!;
    const text = '1221 年出发，1221 年抵达。';
    await commit(request,saveBody(saved,row,text,ref.fieldId,ref.resource));
    const revision = (await state(request)).revision;
    const start = text.lastIndexOf('1221');
    const source = { resourceId:ref.resource,version:2 };
    const calls = [
      ['search_wiki',{query:'洛塔'}],
      ['search_wiki',{query:'北岬'}],
      ['read_version',{...source,start:0,length:200}],
      ['propose_wiki_edit',{ action:'edit',targetId:entry.id,title:'洛妲',aliasField:'别名',basis:'user',reason:'按本轮委托',
        fields:[{name:'年龄',op:'set',values:['22']},{name:'退役',op:'set',values:['false']}],
        locations:[{op:'add',id:cape}],
        bodies:[{...source,start,end:start+4,original:'1221',replacement:'1223',detach:false}] }],
    ] as const;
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
        model:'edit-test',noApiKey:true,expectedRevision:previous.revision}})).ok()).toBe(true);
      const current = await (await request.get(API.collaboration)).json() as CollaborationView;
      expect((await request.post('/api/agent/actions',{data:{type:'policy.update',expectedVersion:current.defaults.version,
        policy:{configured:true,initiative:'respond',contribution:'organize',permissions:{read:'allow',create:'allow',
          modify:'allow',delete:'deny',save:'allow',apply:'allow'}}}})).ok()).toBe(true);
      await page.goto(pageFor(world,'wiki',entry.id));
      if (preview) await page.getByRole('button',{name:'引用当前条目'}).tap();
      else {
        await page.getByRole('link',{name:'主页',exact:true}).first().click();
        await page.getByRole('button',{name:'AI',exact:true}).press('Enter');
      }
      const input = page.getByLabel('向 AI 提问');
      await input.fill((preview ? '先给我看建议，' : '') +
        '洛塔改名洛妲，旧名留作别名，年龄 22，退役为否，另放北岬目录，把正文第二个 1221 改为 1223。');
      await expect(page.getByRole('button',{name:'发送给 AI'})).toBeEnabled();
      await page.screenshot({path:testInfo.outputPath('before.png')});
      await input.press('Enter');
      const proposal = page.getByRole('region',{name:'组合修改建议'});
      await expect(proposal).toContainText('洛妲');
      await expect(proposal).toContainText('1223');
      if (preview) {
        await expect(proposal).toContainText('仅建议');
        await input.fill('原有草稿');
        await page.setViewportSize({width:390,height:844});
        await proposal.getByRole('button',{name:'取消全选'}).tap();
        await proposal.getByRole('checkbox',{name:'年龄',exact:true}).check();
        await proposal.getByRole('button',{name:'返工所选'}).press('Enter');
        await expect(input).toHaveValue(/年龄/);
        await expect(input).not.toHaveValue(/退役/);
        await expect(page.getByText(/条目返工/)).toBeVisible();
        page.once('dialog',dialog => dialog.accept());
        await page.getByRole('button',{name:'退出返工'}).tap();
        await expect(input).toHaveValue('原有草稿');
        expect((await state(request)).revision).toBe(revision);
        await proposal.scrollIntoViewIfNeeded();
        expect(await proposal.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await page.screenshot({path:testInfo.outputPath('choose.png')});
        await proposal.getByRole('button',{name:'采纳 1 项'}).press('Enter');
      } else await expect(proposal.getByRole('button',{name:/采纳/})).toHaveCount(0);
      await expect(proposal).toContainText('已写入 · 版本 ' + (revision + 1));
      await expect(proposal).not.toContainText('核对未完成');
      await page.screenshot({path:testInfo.outputPath('written.png')});
      const verify = async (delta:number) => {
        const after = await state(request);
        expect(after.revision).toBe(revision+delta);
        const object = after.objects.find(o => o.id === entry.id)!;
        expect(titleOf(after,object)).toBe(preview ? '洛塔' : '洛妲');
        expect(locationsOf(after,object).sort()).toEqual((preview ? [port] : [port,cape]).sort());
        expect(object.fields[alias]).toEqual(preview ? undefined : ['洛塔']);
        expect(object.fields[age]).toEqual([delta === 1 ? 22 : 21]);
        expect(object.fields[retired]).toEqual([preview]);
        const body = bodyRefs(after,object)[0]!;
        expect(resourceText(after,body.resource,body.version)).toBe(preview ? text : '1221 年出发，1223 年抵达。');
      };
      await verify(1);
      if (preview) {
        await expect(proposal).toContainText('未采纳');
        await expect(input).toHaveValue('原有草稿');
        return;
      }
      await proposal.getByRole('link',{name:'打开已保存的条目'}).click();
      await expect(tab(page).getByRole('heading',{name:'洛妲'})).toBeVisible();
      await page.getByRole('button',{name:'收起 AI'}).click();
      await page.reload();
      await expect(tab(page).locator('.wiki-prose')).toHaveText('1221 年出发，1223 年抵达。');
      await page.getByRole('button',{name:'AI',exact:true}).press('Enter');
      await proposal.getByRole('button',{name:'撤回部分修改'}).tap();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('checkbox',{name:/年龄/}).check();
      await dialog.getByRole('button',{name:/预览所选修改/}).press('Enter');
      await expect(dialog.getByText('确认恢复')).toBeEnabled();
      await page.screenshot({path:testInfo.outputPath('undo-age.png')});
      await dialog.getByText('确认恢复').click();
      await expect(dialog).toContainText('已恢复');
      await verify(2);
    } finally {
      provider.closeAllConnections();
      await new Promise<void>(resolve => provider.close(() => resolve()));
    }
  });
