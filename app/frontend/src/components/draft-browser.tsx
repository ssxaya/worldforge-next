import { useState, type ReactNode } from 'react';
import { BookOpen, Compass, FileText, Network, Search } from 'lucide-react';
import { useLanguage } from '../language.tsx';
import { Button } from './ui/button.tsx';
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
  return <div className="dw-browser">
    <div className="dw-toolbar">
      <div className="dw-filters">
        {[['', rows.length] as const, ...types].map(([type, count]) =>
          <Button key={type} size="xs" variant="ghost" aria-pressed={current === type} onClick={() => setCategory(type)}>
            <span>{type || t('dwAll')}</span><small>{count}</small>
          </Button>)}
      </div>
      <div className="dw-search"><Search size={14}/><Input type="search" value={query} aria-label={t('dwFind')}
        placeholder={t('dwFind')} onChange={e => setQuery(e.target.value)} /></div>
      {actions}
    </div>
    {visible.length ? <div className="dw-scroll">
      <table aria-label={label}>
        <thead><tr><th>{t('dwName')}</th><th>{t('dwType')}</th><th>{t('dwLinks')}</th><th>{t('dwStatus')}</th></tr></thead>
        <tbody>{visible.map(row => <tr key={row.id} data-selected={selected === row.id}>
          <th scope="row"><Button variant="ghost" disabled={locked} onClick={event => open(row.id, event.currentTarget)}>
            <FileText size={15}/><span>{row.title}</span></Button>
            {row.summary && <small>{row.summary}</small>}{extra?.(row)}</th>
          <td><span className="dw-type" data-color={([...types.keys()].indexOf(row.type) % 5)}>{row.type}</span></td>
          <td><span className="dw-count"><Network size={13}/>{row.links ?? '—'}</span></td>
          <td><span className="dw-state" data-tone={row.tone}>{row.status}</span></td>
        </tr>)}</tbody>
      </table>
    </div> : <div className="dw-empty">{rows.length ? <><BookOpen/>{t('dwNone')}</> : <><Compass/>{empty ?? t('dwNoRows')}</>}</div>}
  </div>;
}
