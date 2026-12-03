import { useState } from 'react';
import { api } from '../../api.ts';
import { useWorkspaceRead } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { ReadStatus } from './live-world.tsx';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog.tsx';
import { Input } from './ui/input.tsx';

export function LiveSearch({ worldId, open, close, navigate }: { worldId: string; open: boolean; close(): void; navigate(path: string): void }) {
  const [query, setQuery] = useState('');
  const [field, setField] = useState('');
  const [submitted, setSubmitted] = useState<{ query: string; field: string; version: number }>();
  const definitions = useWorkspaceRead(open && worldId ? worldId : '', () => api.entry(worldId, worldId));
  const matches = useWorkspaceRead(open && worldId && submitted ? worldId + ':' + submitted.version : '', () => api.search(worldId, submitted!.query, submitted!.field || undefined));
  const searchTerm = field ? query : query.trim();
  const dismiss = () => { setQuery(''); setField(''); setSubmitted(undefined); close(); };
  return <Dialog open={open} onOpenChange={value => { if (!value) dismiss(); }}>
    <DialogContent className="live-search">
      <DialogTitle>搜索世界</DialogTitle>
      <DialogDescription>{worldId ? '查找当前世界的条目、字段、正文和资料。' : '先打开一个世界，再搜索其中的资料。'}</DialogDescription>
      {worldId && <form className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        if (searchTerm) setSubmitted({ query: searchTerm, field, version: (submitted?.version ?? 0) + 1 });
      }}>
        <Input aria-label="搜索条目和资料" autoFocus value={query} maxLength={250} onChange={event => setQuery(event.target.value)} />
        <label>按字段精确查找<select value={field} onChange={event => setField(event.target.value)}>
          <option value="">全文搜索</option>{definitions.data?.definitions.filter(definition => !definition.system && ['text', 'choice'].includes(definition.type)).map(definition => <option key={definition.id} value={definition.id}>{definition.name}</option>)}
        </select></label>
        <Button type="submit" disabled={!searchTerm}>搜索</Button>
      </form>}
      <ReadStatus {...matches} />
      {matches.data?.matches.length === 0 && <p>没有匹配结果。</p>}
      <div className="live-search-results">{matches.data?.matches.map(result => <button key={result.kind + ':' + result.id} onClick={() => {
        navigate(pathFor(worldId, result.kind === 'entry' ? 'wiki' : 'space', result.id));
        dismiss();
      }}><strong>{result.title}</strong><small>{result.source}</small><span>{result.excerpt}</span></button>)}</div>
    </DialogContent>
  </Dialog>;
}
