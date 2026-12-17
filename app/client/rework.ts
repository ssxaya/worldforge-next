import type { ReworkCandidate } from '../contracts/collaboration.ts';
import type { CreationBasis } from '../contracts/creation-chat.ts';

export interface ReworkSlot {
  key: string; group: string; label: string; value: string;
  basis?: CreationBasis; related?: string[]; choices?: { key: string; title: string }[];
  replace(value: string): void;
}

// Build a closed list from this exact version. Never interpret incoming keys as object paths.
export function reworkSlots(draft: ReworkCandidate): ReworkSlot[] {
  const slots: ReworkSlot[] = [];
  if (draft.blueprint) slots.push({
    key: 'blueprint', group: '建议蓝图', label: '蓝图正文', value: draft.blueprint,
    replace(value) { draft.blueprint = value; },
  });
  const { entries = [], relations = [] } = draft.structure ?? {};
  const choices = entries.map(({ key, title }) => ({ key, title }));
  entries.forEach((entry, i) => {
    const group = '条目 ' + (i + 1) + ' · ' + entry.title;
    const add = (part: string, label: string, value: string, set: (value: string) => void, related?: string[]) =>
      slots.push({ key: 'entry.' + i + '.' + part, group, label, value, basis: entry.basis, related,
        replace(next) { set(next); delete entry.basis; } });
    if (!entry.existingId) add('title', '条目名称', entry.title, next => entry.title = next,
      relations.filter(r => r.source === entry.key || r.target === entry.key).map(r => r.title));
    if (entry.concept) add('concept', '概念类型', entry.concept, next => entry.concept = next);
    if (entry.body) add('body', '正文', entry.body, next => entry.body = next);
    entry.fields?.forEach((field, j) => {
      add('field.' + j + '.name', '字段 ' + (j + 1) + ' 名称', field.name, next => field.name = next);
      add('field.' + j + '.value', field.name + ' · 值', field.value, next => field.value = next);
    });
  });
  relations.forEach((relation, i) => {
    for (const part of ['title', 'source', 'target'] as const) slots.push({
      key: 'relation.' + i + '.' + part, group: '关系 ' + (i + 1) + ' · ' + relation.title,
      label: { title: '关系名称', source: '起点', target: '终点' }[part], value: relation[part],
      choices: part === 'title' ? undefined : choices, basis: relation.basis,
      replace(next) { relation[part] = next; delete relation.basis; },
    });
  });
  return slots;
}
