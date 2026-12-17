import { useRef } from 'react';

const maximum = 10000;

export function CallLimit({ value, change, resume = false, disabled = false }: {
  value: number; change(next: number): void; resume?: boolean; disabled?: boolean;
}) {
  const previous = useRef(30);
  const unlimited = value === maximum;
  function toggle(enabled: boolean) {
    if (enabled && Number.isInteger(value) && value >= 3 && value < maximum) previous.current = value;
    change(enabled ? maximum : previous.current);
  }
  return <>
    <div className={resume ? 'recovery-limit' : 'material-limit'}>
      <label>{resume ? '本次调用上限' : '调用上限'}
        <span><input aria-label={resume ? '继续调用上限' : '每次启动或继续最多调用'} type="number"
          min={3} max={maximum} value={value || ''} disabled={disabled || unlimited}
          aria-invalid={!Number.isInteger(value) || value < 3 || value > maximum}
          onChange={event => change(Number(event.target.value))} />次</span>
      </label>
      <label><input type="checkbox" checked={unlimited} disabled={disabled}
        onChange={event => toggle(event.target.checked)} />无上限</label>
    </div>
    {unlimited && <small>本次最多 10,000 次，可能产生较高费用。</small>}
  </>;
}
