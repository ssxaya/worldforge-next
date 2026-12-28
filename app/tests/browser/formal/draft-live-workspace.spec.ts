import { expect, test } from '@playwright/test';
import { newWorld, newObject } from '../../../client/wiki.ts';
import { commit, pageFor, seedEntry, state } from './workbench-fixtures.ts';

test('draft table searches locally and remembers the chosen view per world', async ({ page, request }) => {
  const { worldId, command } = newWorld(await state(request), '灯火群岛', '海灯不灭');
  await commit(request, command);
  const a = await seedEntry(request, worldId, '灯塔');
  const b = await seedEntry(request, worldId, '守夜人');
  await commit(request, newObject(await state(request), worldId, '驻守', 'relation', [b], [a]).command);
  const before = (await state(request)).revision;
  await page.addInitScript(id=>{const key='worldforge.draft.view.'+id;
    if (!localStorage.getItem(key)) localStorage.setItem(key,'graph');
  },worldId);
  await page.goto(pageFor(worldId, 'create', 'draft'));
  const table = page.getByRole('table', {name:'草案条目'});
  await expect(table.getByRole('row', {name:/灯塔/})).toContainText('1');
  const views = page.getByRole('group',{name:'条目关系视图'});
  await expect(views.getByRole('button')).toHaveText(['表格','概览']);
  const map = page.getByRole('region',{name:'关系图谱'});
  const expand = map.getByRole('button',{name:'展开关系图谱'});
  await expand.press('Enter');
  const node = map.getByRole('button',{name:'编辑 灯塔'});
  await node.focus();
  const x = await node.locator('circle').first().getAttribute('cx');
  await node.press('Alt+ArrowRight');
  await expect(node.locator('circle').first()).not.toHaveAttribute('cx',x!);
  await node.press('Escape');
  await expect(expand).toBeFocused();
  const row = table.getByRole('button',{name:'灯塔'});
  await row.press('Enter');
  const peek = page.getByRole('complementary',{name:'条目详情'});
  await expect(peek.getByRole('heading',{name:'灯塔'})).toBeVisible();
  await expect(map).toBeHidden();
  await peek.getByRole('button',{name:/驻守.*守夜人/}).click();
  await expect(peek.getByRole('heading',{name:'守夜人'})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  await page.getByRole('searchbox', {name:'搜索名称或类型'}).fill('灯');
  await expect(table.getByRole('rowheader')).toHaveCount(1);
  await page.getByRole('button', { name:'概览', exact:true }).click();
  await expect(page.getByText('2 个条目 · 1 条关系',{exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByText('2 个条目 · 1 条关系',{exact:true})).toBeVisible();
  await page.getByRole('button', { name:'表格', exact:true }).click();
  await expect(table.getByRole('rowheader')).toHaveCount(2);
  expect((await state(request)).revision).toBe(before);
});

test('live proposals follow checked snapshots, reconnect, revoke and hand off without writing',async ({page,request})=>{
  const world = newWorld(await state(request),'夜港','潮汐');
  await commit(request,world.command);
  const initial = (await state(request)).revision;
  const sessionId = crypto.randomUUID(), taskId = crypto.randomUUID();
  const base = await (await request.get('/api/agent/state')).json();
  const first = {key:'port',title:'夜港城',concept:'城市'};
  const second = {key:'tower',title:'潮汐塔',concept:'建筑'};
  const requestBody = {worldId:world.worldId,phase:'foundation',mode:'suggest',bodyEnabled:true,prompt:'',quotes:[]};
  const task = {id:taskId,sessionId,title:'构思',step:'构思',status:'running',reads:[],needed:[],grants:[],conversation:requestBody};
  const snapshots:number[] = [];
  let version = 1, denied = false;
  const data = () => ({...base,eventId:base.eventId+version,tasks:[{...task,
    grants:denied ? ['changed'] : [],creationPreview:{stage:'proposal',sequence:version,entries:1,relations:0,batchCount:0}}]});
  await page.addInitScript(()=>{
    const Original = window.EventSource;
    window.EventSource = class extends Original {
      constructor(url:string|URL) {
        super(url);
        if (String(url).endsWith('/agent/events')) {
          super.close();
          window.addEventListener('mockState',event=>{
            const value=(event as CustomEvent).detail;
            if (value) this.dispatchEvent(new MessageEvent('collaboration',{data:JSON.stringify(value)}));
            else this.dispatchEvent(new Event('error'));
          });
        }
      }
    };
  });
  await page.route('**/api/agent/state',route=>route.fulfill({json:data()}));
  await page.route('**/api/agent/creation-preview',route=>{
    const input = route.request().postDataJSON();
    expect(input.taskId).toBe(taskId);
    if (denied) return route.fulfill({status:403,json:{error:{code:'PERMISSION_REQUIRED',message:'受保护'}}});
    if (input.key) return route.fulfill({json:{status:'detail',sequence:version,entry:{...first,body:'潮位记录 '+version}}});
    snapshots.push(version);
    return route.fulfill({json:{status:'snapshot',sequence:version,bodyKeys:['port'],structure:{
      entries: version === 1 ? [first] : [first,second],relations:[]}}});
  });
  await page.goto(pageFor(world.worldId,'create','draft'));
  const publish = async (detail:unknown) => page.evaluate(detail=>window.dispatchEvent(new CustomEvent('mockState',{detail})),detail);
  await expect(page.getByText(/连接中断，等待同步|正在同步|尚未写入|生成完成后可审阅/).first()).toBeVisible();
  await publish(data());
  await expect(page.getByRole('button',{name:'确认创建'})).toBeDisabled();
  const table = page.getByRole('table',{name:'本轮建议'});
  await expect(page.getByRole('region',{name:'关系图谱'})).toContainText('本轮建议 · 1 个条目');
  await table.getByRole('button',{name:'夜港城'}).click();
  const peek=page.getByRole('complementary',{name:'条目详情'});
  await expect(peek).toContainText('潮位记录 1');
  await publish(data());
  version++;
  await publish(data());
  await expect(peek).toContainText('潮位记录 2');
  await expect(table.getByRole('rowheader')).toHaveCount(2);
  expect(snapshots).toEqual([1,2]);
  await publish(null);
  await expect(page.getByText(/连接中断，等待同步/)).toBeVisible();
  version++;
  await publish(data());
  await expect(peek).toContainText('潮位记录 3');
  denied=true;
  await publish(data());
  await expect(page.getByRole('alert').filter({hasText:'预览暂不可用'})).toBeVisible();
  await expect(peek).toHaveCount(0);
  await expect(table).toHaveCount(0);
  denied=false;
  version++;
  await publish(data());
  await table.getByRole('button',{name:'夜港城'}).click();
  await expect(peek).toContainText('潮位记录 4');
  await publish({...base,eventId:base.eventId+5,tasks:[{...task,status:'completed',conversation:{...requestBody,reply:{
    basedOnRevision:initial,message:'已完成',structure:{entries:[{...first,body:'最后一版'},second],relations:[]}}}}]});
  await expect(peek).toContainText('最后一版');
  await expect(page.getByRole('button',{name:'确认创建'})).toBeEnabled();
  await expect(page.getByRole('button',{name:'审阅本轮'})).toBeVisible();
  await peek.getByRole('button',{name:'关闭详情'}).click();
  await expect(page.getByRole('region',{name:'关系图谱'})).toContainText('本轮建议 · 2 个条目');
  expect((await state(request)).revision).toBe(initial);
});
