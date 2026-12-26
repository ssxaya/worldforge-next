import {expect,type Locator,type TestInfo} from '@playwright/test';

// 480 CSS px is the available width of a 1440 px window at 300% zoom.
// Keep pointer and keyboard behavior native, including the scroll containers.
export async function largeText(area:Locator,info:TestInfo,name:string,control?:Locator){
  const page=area.page(), viewport=page.viewportSize()!;
  const original=await page.evaluate(()=>({size:document.documentElement.style.fontSize,
    dark:document.documentElement.classList.contains('dark')}));
  const set=(dark:boolean,size:string)=>page.evaluate(({dark,size})=>{
    document.documentElement.classList.toggle('dark',dark);
    document.documentElement.style.fontSize=size;
  },{dark,size});
  try{
    await page.setViewportSize({width:480,height:580});
    for(const dark of [false,true]){
      await set(dark,'22px');
      await expect(area).toBeVisible();
      if(control) await control.click({trial:true});
      await expect.poll(()=>area.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
      await page.screenshot({path:info.outputPath(name+(dark?'-dark':'-light')+'.png'),animations:'disabled'});
    }
  } finally {
    await set(original.dark,original.size);
    await page.setViewportSize(viewport);
  }
}
