import type { EffortMode, ModelSettings } from "../../../contracts/creation-chat"
import { SettingsSelect } from "./settings-select"

const labels = { auto: "自动", default: "使用服务默认", low: "低", medium: "中", high: "高" }

export function EffortSelect({ label, value, levels, disabled, change }: {
  label: string
  value: EffortMode
  levels: ModelSettings["effortLevels"]
  disabled: boolean
  change(mode: EffortMode): void
}) {
  const modes: EffortMode[] = ["auto", ...levels ?? [], "default"]
  const options = modes.map(mode => ({ value: mode, label: labels[mode], disabled: false }))
  if (!modes.includes(value)) options.push({ value, label: labels[value] + "（暂不可用）", disabled: true })
  return <SettingsSelect label={label} value={value} options={options} disabled={disabled}
    onChange={next => { const mode = modes.find(item => item === next); if (mode) change(mode) }} />
}
