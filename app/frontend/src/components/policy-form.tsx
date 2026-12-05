import { forwardRef, useEffect, useState } from 'react';
import { operations, type Policy } from '../../../contracts/collaboration.ts';
import { useDirtyGuard, type DirtyHandle } from '../hooks/useDirtyGuard.ts';
const labels = { read: '读取', create: '创建', modify: '修改', delete: '删除', save: '保存', apply: '应用成果' };
export const PolicyForm = forwardRef<DirtyHandle, { policy: Policy; busy: boolean; workbench?: boolean; compact?: boolean; save(policy: Omit<Policy, 'version'>, version: number): Promise<Policy | undefined> }>(function PolicyForm({ policy, busy, workbench, compact, save }, ref) {
  const [draft, setDraft] = useState(policy), [saved, setSaved] = useState(JSON.stringify(policy));
  const dirty = JSON.stringify(draft) !== saved;
  useDirtyGuard(ref, () => dirty);
  useEffect(() => { if (!dirty) { setDraft(policy); setSaved(JSON.stringify(policy)); } }, [policy.version]);
  const values = Object.values(draft.permissions), uniform = values.length && values.every(v => v === values[0]) ? values[0]! : 'custom';
  const select = (label: string, accessibleLabel: string, value: string, options: [string, string][], onChange: (value: string) => void) =>
    workbench ? <SettingsSelect label={label} accessibleLabel={accessibleLabel} value={value} disabled={busy} onChange={onChange}
      options={options.map(([value, label]) => ({ value, label, disabled: value === 'custom' }))} />
    : <label>{label}<select disabled={busy} aria-label={accessibleLabel} value={value} onChange={event => onChange(event.target.value)}>
      {options.map(([value, label]) => <option key={value} value={value} disabled={value === 'custom'}>{label}</option>)}
    </select></label>;
  return <form onSubmit={async e => { e.preventDefault(); const { version, ...input } = draft; const result = await save({ ...input, configured: true }, version); if (result) { setDraft(result); setSaved(JSON.stringify(result)); } }}>
    {!compact && !policy.configured && <p className={workbench ? 'settings-help' : undefined}>{workbench ? '尚未确认协作设置。保存后才会应用。' : '尚未确认协作设置。以下只是可调整的起点，保存后才采用。'}</p>}
    {select('主动性', '协作主动性', draft.initiative, [['respond', '按我的指令进行'], ['suggest', '主动提出建议'], ['advance', '在授权内主动推进']], value => setDraft({ ...draft, initiative: value as Policy['initiative'] }))}
    {select('操作权限', '协作操作权限', uniform, [['ask', '操作前询问'], ['allow', '允许操作'], ['deny', '禁止操作'], ['custom', '按详细操作分别配置']], value => setDraft({ ...draft, permissions: Object.fromEntries(operations.map(o => [o, value])) as Policy['permissions'] }))}
    {select('创作参与度', '协作创作参与度', draft.contribution, [['organize', '以整理已有内容为主'], ['expand', '允许补充与完善'], ['create', '积极参与构思']], value => setDraft({ ...draft, contribution: value as Policy['contribution'] }))}
    {!compact && <details className={workbench ? 'settings-details' : undefined}><summary>详细操作权限</summary><div className={workbench ? undefined : 'collaboration-permissions'}>{operations.map(o => <div key={o}>
      {select(labels[o], labels[o] + '权限', draft.permissions[o], [['allow', '允许'], ['ask', '询问'], ['deny', '禁止']], value => setDraft({ ...draft, permissions: { ...draft.permissions, [o]: value } }))}
    </div>)}</div></details>}
    {!compact && <p className={workbench ? 'settings-help' : undefined}>{workbench ? '已经开始的任务沿用原授权。' : '主动性和创作参与度分别保存。执行仍按操作权限判定，已经开始的任务使用原授权。'}</p>}
    {workbench ? <div className="settings-actions">
      <Button size="sm" disabled={busy || (!dirty && policy.configured)}>保存协作设置</Button>
      {!compact && <Button type="button" size="sm" variant="outline" disabled={busy || !dirty} onClick={() => { setDraft(policy); setSaved(JSON.stringify(policy)); }}>取消</Button>}
    </div> : <button disabled={busy} className="button-primary">保存协作设置</button>}
  </form>;
});
import { SettingsSelect } from './settings-select.tsx';
import { Button } from './ui/button.tsx';
