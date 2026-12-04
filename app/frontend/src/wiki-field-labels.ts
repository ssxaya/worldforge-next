import type { DefinitionInput } from '../../contracts/workspace.ts';

export const fieldTypeLabels = {
  text: '文本', number: '数字', boolean: '开关', choice: '选项',
  link: '链接', reference: '条目引用', resource: '资料引用', json: 'JSON',
} satisfies Record<DefinitionInput['type'], string>;
