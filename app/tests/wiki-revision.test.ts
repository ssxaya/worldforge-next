import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviseText, selectedChanges, type WikiChange } from '../contracts/wiki-revision.ts';

const text = '档案写着 1221 年。伊莱恩于 1221 年加入灰烬骑士团，担任先锋。';
function change(start: number, original: string, replacement: string): WikiChange {
  return {id: String(start), start, end: start + original.length, original, replacement, reason: '校订', basis: 'user', evidence: []};
}
test('第二个年份与职务独立选择，未选内容逐字保留', () => {
  const year = change(text.lastIndexOf('1221'),'1221','1223'), role = change(text.indexOf('先锋'),'先锋','斥候');
  const both = [year,role];
  assert.equal(reviseText(text, selectedChanges(both,{[year.id]:'accept',[role.id]:'reject'})), '档案写着 1221 年。伊莱恩于 1223 年加入灰烬骑士团，担任先锋。');
  assert.equal(reviseText(text, selectedChanges(both,{})), text);
  assert.equal(reviseText(text, [role,year]), '档案写着 1221 年。伊莱恩于 1223 年加入灰烬骑士团，担任斥候。');
});
test('安全插入、删除、格式边界、换行与代理对', () => {
  const source = '🌙夜色，**灰烬**。\r\n\r\n[[id|城门]]';
  assert.equal(reviseText(source,[change(2,'','初'),change(3,'色',''),change(7,'灰烬','灯火')]),'🌙初夜，**灯火**。\r\n\r\n[[id|城门]]');
  for (const c of [change(1,'','a'),change(0,'🌙','🌙'),change(2,'城','人'),change(-1,'','a'),change(5,'**',''),change(2,'夜','\n')])
    assert.throws(() => reviseText(source,[c]));
  assert.throws(() => reviseText('', [change(0,'','新增')]));
});
test('拒绝链接、代码、表格、转义、跨段及结构改变', () => {
  for (const source of ['[[id|片段]]','[文字](片段)','~~~\n片段\n~~~','`片段`','| 名称 |\n|---|\n|片段|','\\*片段'])
    assert.throws(() => reviseText(source,[change(source.indexOf('片段'),'片段','新')]));
  assert.throws(() => reviseText('文字',[change(0,'','# ')]));
  assert.throws(() => reviseText('甲\n\n乙',[change(0,'甲\n\n乙','词')]));
});
test('拒绝重复 ID、重叠、同点插入和超量', () => {
  const a = change(0,'档案','记录');
  for (const list of [[a,a],[a,change(1,'案','本')],[change(2,'','新'),{...change(2,'','旧'),id:'b'}],[change(0,'档','新'.repeat(4001))]])
    assert.throws(() => reviseText(text,list));
});
