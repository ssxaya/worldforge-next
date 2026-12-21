import assert from 'node:assert/strict';
import {test} from 'node:test';
import {loadLocale,formatters,zh,en,type Message} from '../frontend/src/i18n.ts';
test('基础词条、参数和复数分支完整，缺译回退中文',()=>{
  const ids=Object.keys(zh) as Message[];
  assert.deepEqual(Object.keys(en).sort(),ids.sort());
  const args=(s:string)=>s.match(/\{\w+\}/g)?.sort()??[];
  for(const key of ids){
    assert.ok(zh[key].trim());
    const text=en[key]!;
    for(const line of typeof text==='string'?[text]:[text.one,text.other]){
      assert.ok(line.trim(),key);
      assert.deepEqual(args(line),args(zh[key]),key);
    }
  }
  assert.equal(formatters('en',{}).t('retry'),'重试');
  assert.equal(formatters('en').t('items',{count:1}),'1 item');
  assert.equal(formatters('en').t('items',{count:2000}),'2,000 items');
  assert.notEqual(formatters('en').date(0),formatters('zh-CN').date(0));
});
test('无效偏好与无法读取时回退中文',()=>{
  assert.equal(loadLocale(()=>({getItem:()=>'en'})),'en');
  assert.equal(loadLocale(()=>({getItem:()=>'invalid'})),'zh-CN');
  assert.equal(loadLocale(()=>{throw new Error();}),'zh-CN');
});
