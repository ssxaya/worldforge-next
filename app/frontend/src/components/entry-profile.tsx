import { Fragment, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ContactRound } from 'lucide-react';
import { titleOf, valuesFor } from '../../../client/wiki.ts';
import type { ContentObject, WorkspaceState } from '../../../contracts/workspace.ts';
import type { DirectoryEntry } from '../../../contracts/workspace-read.ts';
import { formatWikiValue } from '../WikiFields.tsx';
import { api } from '../api.ts';
import { useWorkspaceRead, workspaceState } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { Button } from './ui/button.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible.tsx';
import '../styles/wiki-article.css';

async function readEdge(world: string, id: string, revision: number) {
  const detail = await api.entry(world, id,true);
  const { object } = detail;
  if (detail.revision !== revision || object.worldId !== world || object.id !== id || object.fields['sys.kind']?.[0] !== 'relation') {
    throw new Error('关系版本已变化');
  }
  const state = workspaceState(detail, []);
  const ends = (mark: 'source' | 'target') => [...new Set(valuesFor(state, object, mark).flatMap(value =>
    value && typeof value === 'object' && 'ref' in value ? [String(value.ref)] : []))];
  const source = ends('source'), target = ends('target');
  const names = new Map(detail.linked.filter(row => row.worldId === world).map(row => [row.id, row.title]));
  if (!source.length || !target.length || [...source, ...target].some(end => !names.has(end))) return;
  return { source, target, names, title: titleOf(state, object), id };
}

type Props = { state: WorkspaceState; object: ContentObject; linked: DirectoryEntry[]; active: boolean; showFields(): void };
export function EntryProfile({ state, object, linked, active, showFields }: Props) {
  const { id, worldId } = object;
  const [limit, setLimit] = useState(3);
  const ids = [...new Set(linked.filter(row => row.worldId === worldId && row.kind === 'relation' && !row.relationDefinition).map(row => row.id))];
  // The parent keys this cache by world, entry and revision. Reuse previous batches on expansion.
  const cache = useRef(new Map<string, ReturnType<typeof readEdge>>());
  const batch = ids.slice(0, limit);
  const result = useWorkspaceRead(batch.length ? JSON.stringify(batch) : '', async () => {
    const rows = await Promise.allSettled(batch.map(key => {
      const request = cache.current.get(key) ?? readEdge(worldId, key, state.revision);
      cache.current.set(key, request);
      return request;
    }));
    rows.forEach((row, i) => { if (row.status === 'rejected') cache.current.delete(batch[i]!); });
    return { errors: rows.some(row => row.status === 'rejected'),
      edges: rows.flatMap(row => row.status === 'fulfilled' && row.value && [...row.value.source, ...row.value.target].includes(id) ? [row.value] : []) };
  }, active);
  const facts = state.definitions.flatMap(d => {
    if (d.system || d.type === 'json' || d.type === 'resource' || d.marks.some(mark => !['summary','time-start','time-end','time-point'].includes(mark))) return [];
    const value = object.fields[d.id]?.map(item => formatWikiValue(state, d, item).trim()).filter(Boolean).join('、');
    return value && value.length <= 90 ? [{ id: d.id, name: d.name, value }] : [];
  }).slice(0, 8);
  const edges = result.data?.edges ?? [];
  if (!facts.length && !edges.length && !result.loading && !result.data?.errors && limit >= ids.length) return null;
  const side = (group: string[], names: Map<string,string>) => group.map((key, i) => <Fragment key={key}>
    {i > 0 && '、'}{key === id ? names.get(key) : <a href={pathFor(worldId, 'wiki', key)}>{names.get(key)}</a>}
  </Fragment>);
  const label = <><ContactRound size={17} />条目资料</>;
  return <aside className="wiki-profile" aria-label="条目资料">
    <Collapsible>
      <h2>{label}</h2>
      <CollapsibleTrigger className="wiki-profile-toggle">{label}<ChevronDown size={16} /></CollapsibleTrigger>
      <CollapsibleContent forceMount className="wiki-profile-content">
        {facts.length > 0 && <dl>{facts.map(fact => <Fragment key={fact.id}><dt>{fact.name}</dt><dd>{fact.value}</dd></Fragment>)}</dl>}
        {(edges.length > 0 || result.loading || result.data?.errors || limit < ids.length) && <section aria-label="正式关系">
          <h3>正式关系</h3>
          {edges.map(edge => <p key={edge.id}>{side(edge.source, edge.names)} → <a href={pathFor(worldId, 'wiki', edge.id)}>{edge.title}</a> → {side(edge.target, edge.names)}</p>)}
          {result.loading && <span role="status">正在读取关系…</span>}
          {result.data?.errors && <Button size="sm" variant="outline" onClick={result.retry}>重试未读取的关系</Button>}
          {limit < ids.length && <Button size="sm" variant="ghost" disabled={result.loading} onClick={() => setLimit(n => n + 3)}>更多关系</Button>}
        </section>}
        <Button variant="ghost" size="sm" onClick={event => {
          event.currentTarget.closest('article')?.querySelector<HTMLElement>('[role="tab"]:nth-child(2)')?.focus();
          showFields();
        }}>查看全部字段<ChevronRight /></Button>
      </CollapsibleContent>
    </Collapsible>
  </aside>;
}
