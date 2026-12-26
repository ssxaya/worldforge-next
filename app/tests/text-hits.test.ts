import {test} from 'node:test';
import assert from 'node:assert/strict';
import { textHits } from '../backend/server/text-hits.ts';

test('转义与实体保留原文范围，排除链接和代码',()=>{
  const text='🌊 北岬 &amp; 南港 \\* 北岬 [[北&#x5cac;|港&amp;口]]\r\n'
    +'甲'.repeat(65536)+'&#x1f30a; 北岬 [北岬](test) '+String.fromCharCode(96)+'北岬'+String.fromCharCode(96)+'\n\n~~~\n北岬\n~~~';
  const find=(q:string,m:'link'|'mention'='mention')=>[...textHits(text,q,m,()=>assert.fail('unexpected skip'))].map(h=>text.slice(h.start,h.end));
  assert.deepEqual(find('北岬'),['北岬','北岬','北岬']);
  assert.deepEqual(find('🌊'),['🌊','&#x1f30a;']);
  assert.deepEqual(find('北岬 & 南港 *'),['北岬 &amp; 南港 \\*']);
  assert.deepEqual(find('北岬','link'),['[[北&#x5cac;|港&amp;口]]']);
  assert.deepEqual(find('港&口','link'),find('北岬','link'));
});

test('双链目标、显示名、普通提及与代码分开定位', () => {
  const text = '北岬 [[北岬]] [[abc|北岬]] `[[北岬]]` 北岬';
  const positions = (query:string, mode:'link'|'mention'|'all') => [...textHits(text,query,mode)].map(h => text.slice(h.start,h.end));
  assert.deepEqual(positions('北岬','link'), ['[[北岬]]','[[abc|北岬]]']);
  assert.deepEqual(positions('abc','link'), ['[[abc|北岬]]']);
  assert.deepEqual(positions('北岬','mention'), ['北岬','北岬']);
  assert.equal(positions('北岬','all').length, 5);
  assert.deepEqual(positions('北','link'), []);
});
