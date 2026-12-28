import { useState, type ReactNode } from 'react';
import { BookOpen, Compass, FileText, ListFilter, Search, Type, CircleChevronDown, ArrowUpRight, CircleDashed, AlignLeft } from 'lucide-react';
import { useLanguage } from '../language.tsx';
import { Button } from './ui/button.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.tsx';
import { Input } from './ui/input.tsx';
import '../styles/draft-browser.css';

export type BrowserRow = {
  id: string; title: string; type: string; status: string; links?: number;
  tone?: 'pending' | 'attention' | 'writing'; summary?: string;
};

export function DraftBrowser({ rows, label, open, actions, empty, selected, locked, extra }: {
  rows: BrowserRow[]; label: string; open(id: string, trigger: HTMLButtonElement): void;
  actions?: ReactNode; empty?: ReactNode; selected?: string; locked?: boolean;
  extra?(row: BrowserRow): ReactNode;
}) {
  const { t } = useLanguage();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const types = new Map<string, number>();
  for (const row of rows) types.set(row.type, (types.get(row.type) ?? 0) + 1);
  const current = types.has(category) ? category : '';
  const needle = query.trim().toLocaleLowerCase();
  const visible = rows.filter(row => (!current || row.type === current) &&
    (!needle || [row.title, row.type].some(value => value.toLocaleLowerCase().includes(needle))));
  const summary = rows.some(row=>!!row.summary);
  return <div className="dw-browser">
    <div className="dw-toolbar">
      <Select value={'type:'+current} onValueChange={value=>setCategory(value.slice(5))}>
        <SelectTrigger size="sm" className="dw-filter" aria-label={t('dwFilter')}>
          <ListFilter size={15}/><SelectValue/>
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          {[['', rows.length] as const, ...types].map(([type,count])=>
            <SelectItem key={type} value={'type:'+type}>{type || t('dwAll')} <small>{count}</small></SelectItem>)}
        </SelectContent>
      </Select>
      <div className="dw-search"><Search size={14}/><Input type="search" value={query} aria-label={t('dwFind')}
        placeholder={t('dwFind')} onChange={e => setQuery(e.target.value)} /></div>
      {actions}
    </div>
    {visible.length ? <div className="dw-scroll">
      <table aria-label={label} data-summary={summary}>
        <thead><tr>
          <th><Type/>{t('dwName')}</th>
          <th><CircleChevronDown/>{t('dwType')}</th>
          <th><ArrowUpRight/>{t('dwLinks')}</th>
          <th><CircleDashed/>{t('dwStatus')}</th>
          {summary && <th className="dw-summary"><AlignLeft/>{t('dwSummary')}</th>}
        </tr></thead>
        <tbody>{visible.map(row => <tr key={row.id} data-selected={selected === row.id}>
          <th scope="row"><Button variant="ghost" disabled={locked} onClick={event => open(row.id, event.currentTarget)}>
            <FileText size={15}/><span>{row.title}</span></Button>
            {extra?.(row)}</th>
          <td><span className="dw-type" data-color={([...types.keys()].indexOf(row.type) % 5)}>{row.type}</span></td>
          <td><span className="dw-count"><span>{t('dwLinks')}</span>{row.links ?? '—'}</span></td>
          <td><span className="dw-state" data-tone={row.tone}>{row.status}</span></td>
          {summary && <td className="dw-summary" title={row.summary}>{row.summary}</td>}
        </tr>)}</tbody>
      </table>
    </div> : <div className="dw-empty">{rows.length ? <><BookOpen/>{t('dwNone')}</> : <><Compass/>{empty ?? t('dwNoRows')}</>}</div>}
  </div>;
}
