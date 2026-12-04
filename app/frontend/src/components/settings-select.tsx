import { useId } from 'react';
import { Label } from './ui/label.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.tsx';

type Option = { value: string; label: string; disabled?: boolean };

export function SettingsSelect({ label, accessibleLabel, value, disabled, options, onChange }: {
  label: string;
  accessibleLabel?: string;
  value: string;
  disabled?: boolean;
  options: Option[];
  onChange(value: string): void;
}) {
  const id = useId();
  return <div className="preference-row">
    <Label htmlFor={id}>{label}</Label>
    <Select value={value || ':'} disabled={disabled} onValueChange={next => onChange(next === ':' ? '' : next)}>
      <SelectTrigger id={id} aria-label={accessibleLabel} className="settings-control"><SelectValue /></SelectTrigger>
      <SelectContent>{options.map(option => <SelectItem key={option.value} value={option.value || ':'} disabled={option.disabled}>{option.label}</SelectItem>)}</SelectContent>
    </Select>
  </div>;
}
