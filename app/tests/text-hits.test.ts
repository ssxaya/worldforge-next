import {test} from 'node:test';
import assert from 'node:assert/strict';
import { textHits } from '../backend/server/text-hits.ts';

test('双链目标、显示名、普通提及与代码分开定位', () => {
  const text = '北岬 [[北岬]] [[abc|北岬]] `[[北岬]]` 北岬';
  const positions = (query:string, mode:'link'|'mention'|'all') => [...textHits(text,query,mode)].map(h => text.slice(h.start,h.end));
  assert.deepEqual(positions('北岬','link'), ['[[北岬]]','[[abc|北岬]]']);
  assert.deepEqual(positions('abc','link'), ['[[abc|北岬]]']);
  assert.deepEqual(positions('北岬','mention'), ['北岬','北岬']);
  assert.equal(positions('北岬','all').length, 5);
  assert.deepEqual(positions('北','link'), []);
});
