import { z } from 'zod';

export const identityInput = z.strictObject({
  action:z.literal('identity'),op:z.enum(['unlink','delete','reverse','endpoints','merge','split','connect']),
  targetId:z.uuid().nullable(),otherId:z.uuid().nullable(),title:z.string().trim().min(1).max(160).nullable(),
  from:z.array(z.uuid()).max(100),to:z.array(z.uuid()).max(100),
  fields:z.array(z.strictObject({fieldId:z.uuid(),mode:z.enum(['keep','source','combine'])})).max(100),
  redirects:z.array(z.strictObject({ownerId:z.uuid(),fieldId:z.uuid()})).max(500),
});
const name = z.string().trim().min(1).max(100);
export const compositeInput = z.strictObject({
  action:z.enum(['edit','create','copy','folder']),
  targetId:z.uuid().nullable().describe('修改或复制填已查阅条目编号，新建条目或文件夹填 null。'),
  title:z.string().trim().min(1).max(160).nullable().describe('新名称，原名不变填 null。'),
  aliasField:name.nullable().describe('改名时若要保留旧名，填已有别名字段名称或编号。'),
  fields:z.array(z.strictObject({
    name, op:z.enum(['set','add','remove','clear','unset']),
    values:z.array(z.string().max(8000)).max(64).describe('逐项文本。布尔用 true 或 false，引用用编号，资源用 {resource,version} 的 JSON。clear 清空值，unset 移除字段，两者填 []。'),
  })).max(50),
  locations:z.array(z.strictObject({
    op:z.enum(['add','remove','move','clear']).describe('move 只用于原来至多一个位置。多位置请指定 remove 和 add。clear 转待整理。'),
    id:z.uuid().nullable(),
  })).max(24),
  bodies:z.array(z.strictObject({
    resourceId:z.uuid(), version:z.int().positive(), start:z.int().nonnegative(), end:z.int().nonnegative(),
    original:z.string().max(6000), replacement:z.string().max(6000),
    detach:z.boolean().describe('按 read_version 证据的 UTF-16 绝对区间替换。共享正文必须明确另存才可填 true。'),
  })).max(20),
});

export const batchInput=z.strictObject({
  action:z.literal('batch'),targetId:z.null(),
  template:z.strictObject({id:z.uuid(),add:z.array(z.uuid()).max(100),remove:z.array(z.uuid()).max(100)}).nullable(),
  edits:z.array(compositeInput).max(300),identities:z.array(identityInput).max(100),
  fill:z.strictObject({prefix:name,source:name,field:name}).nullable(),
  definition:z.strictObject({op:z.enum(['create','alter','delete']),id:z.uuid().nullable(),name,
    type:z.enum(['number','text','boolean','choice']),comment:z.string().max(4000).nullable(),
    constraints:z.string().max(4000).nullable().describe('完整约束 JSON 或 null 保持已有约束。'),
    replace:z.array(z.strictObject({from:z.string(),to:z.string()})).max(300)}).nullable(),
});

export const spaceInput=z.strictObject({
  action:z.literal('space'),op:z.enum(['save','move','copy','replace','archive','delete']),
  targetId:z.uuid().nullable(),version:z.int().positive().nullable(),path:z.string().trim().min(1).max(500).nullable(),
  text:z.string().min(1).max(32000).nullable(),
});
