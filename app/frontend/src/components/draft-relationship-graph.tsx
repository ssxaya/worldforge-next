import { useId, useState, type KeyboardEvent } from 'react';
import type { DraftRelations, DraftStructureRow } from './draft-relations.ts';
import { Button } from './ui/button.tsx';

const width = 548;
const nodeWidth = 152;
const nodeHeight = 52;
const rowGap = 72;
const middle = width / 2;
const tagWidth = 108;
type Node = { row: DraftStructureRow; x: number; y: number; left: boolean };

function short(text: string, max: number) {
  const characters = Array.from(text);
  return characters.length <= max ? text : characters.slice(0, max - 1).join('') + '…';
}

function layout({ entries, edges }: DraftRelations) {
  const nodes = new Map<string, Node>();
  const available = new Map(entries.map(row => [row.id, row]));
  const counts = [0, 0];
  function place(id: string, left: boolean) {
    const row = available.get(id);
    if (!row || nodes.has(id)) return;
    const lane = left ? 0 : 1;
    const y = 18 + counts[lane]! * rowGap;
    counts[lane]! += 1;
    nodes.set(id, { row, left, x: left ? 20 : width - 20 - nodeWidth, y });
  }
  for (const { source, target } of edges) {
    const side = source.map(id => nodes.get(id)).find(Boolean)?.left
      ?? !(target.map(id => nodes.get(id)).find(Boolean)?.left ?? false);
    source.forEach(id => place(id, side));
    target.forEach(id => place(id, !side));
  }
  entries.forEach(row => place(row.id, counts[0]! <= counts[1]!));
  return nodes;
}

function branch(node: Node, y: number, target: boolean) {
  const x = node.left ? node.x + nodeWidth : node.x;
  const port = node.y + nodeHeight / 2 + (target ? 9 : -9);
  const tag = middle + (node.left ? -tagWidth / 2 : tagWidth / 2);
  const bend = (x + tag) / 2;
  return target ? `M${tag} ${y} C${bend} ${y} ${bend} ${port} ${x} ${port}`
    : `M${x} ${port} C${bend} ${port} ${bend} ${y} ${tag} ${y}`;
}

export function DraftRelationshipGraph({ data, edit, locked, archived, typeLabel }: {
  data: DraftRelations; locked: boolean; archived: boolean;
  edit(row: DraftStructureRow, trigger: HTMLElement | SVGElement): void;
  typeLabel(row: DraftStructureRow): string;
}) {
  const marker = useId();
  const [highlight, setHighlight] = useState('');
  const nodes = layout(data);
  const edgeNodes = (ids: string[]) => ids.flatMap(id => nodes.get(id) ?? []);
  const relations = data.edges.map(edge => {
    const source = edgeNodes(edge.source);
    const target = edgeNodes(edge.target);
    const connected = source.length > 0 && target.length > 0 && source.length === edge.source.length && target.length === edge.target.length;
    const all = [...source, ...target];
    const y = connected ? all.reduce((sum, node) => sum + node.y + nodeHeight / 2, 0) / all.length : 0;
    return { ...edge, source, target, connected, y };
  });
  const linked = relations.filter(edge => edge.connected).sort((a, b) => a.y - b.y);
  let lastTag = 0;
  const tags = linked.map(edge => {
    lastTag = Math.max(edge.y, lastTag + 31);
    return { ...edge, y: lastTag };
  });
  const height = Math.max(100, lastTag + 30, ...[...nodes.values()].map(node => node.y + nodeHeight + 18));
  const action = archived ? '查看' : '编辑';
  const activate = (event: KeyboardEvent<SVGElement>, row: DraftStructureRow) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (!locked) edit(row, event.currentTarget);
  };
  const interaction = (row: DraftStructureRow, label: string) => ({
    role: 'button', tabIndex: locked ? -1 : 0, 'aria-disabled': locked,
    'aria-label': label, onClick: (event: React.MouseEvent<SVGElement>) => { if (!locked) edit(row, event.currentTarget); },
    onKeyDown: (event: KeyboardEvent<SVGElement>) => activate(event, row),
    onFocus: () => setHighlight(row.id), onBlur: () => setHighlight(''),
  });
  if (!nodes.size && !relations.length && !data.loading) return <p className="draft-table-empty">还没有条目或关系。</p>;
  return <>
    {nodes.size > 0 && <div className="draft-graph-scroll" role="region" aria-label="条目关系图" tabIndex={0}>
      <svg className="draft-graph" viewBox={`0 0 ${width} ${height}`} aria-label="条目和关系的方向" onPointerLeave={() => setHighlight('')}>
        <defs><marker id={marker} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M1 1l7 4-7 4" fill="none" stroke="context-stroke" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </marker></defs>
        {tags.map(edge => <g key={edge.row.id} className="draft-graph-edge" data-highlighted={highlight === edge.row.id ||
          [...edge.source, ...edge.target].some(node => node.row.id === highlight)} onPointerEnter={() => setHighlight(edge.row.id)}
          {...interaction(edge.row, `${action}关系 ${edge.row.title}：${edge.description}`)}>
          <title>{`${edge.row.title}：${edge.description}`}</title>
          {edge.source.map(node => <path key={`s:${node.row.id}`} className="draft-graph-line" d={branch(node, edge.y, false)} />)}
          {edge.target.map(node => <path key={`t:${node.row.id}`} className="draft-graph-line" d={branch(node, edge.y, true)} markerEnd={`url(#${marker})`} />)}
          <rect x={middle - tagWidth / 2} y={edge.y - 12} width={tagWidth} height="24" rx="8" />
          <text x={middle} y={edge.y} textAnchor="middle" dominantBaseline="central">{short(edge.row.title, 8)}</text>
        </g>)}
        {[...nodes.values()].map(({ row, x, y }) => <g key={row.id} className="draft-graph-node" onPointerEnter={() => setHighlight(row.id)}
          {...interaction(row, `${action} ${row.title}`)}>
          <title>{row.title}</title>
          <rect x={x} y={y} width={nodeWidth} height={nodeHeight} rx="10" />
          <text x={x + 12} y={y + 21}>{short(row.title, 10)}</text>
          <text x={x + 12} y={y + 39} className="draft-graph-type">{row.staged || row.changed ? '待保存' : typeLabel(row)}</text>
        </g>)}
      </svg>
    </div>}
    {data.loading && <p className="draft-muted" role="status">正在读取关系…</p>}
    {relations.some(edge => !edge.connected) && <div className="draft-relation-fallback">
      <span className="draft-muted">未在图中连线</span>{relations.filter(edge => !edge.connected).map(({ row, description }) =>
        <Button key={row.id} variant="outline" size="xs" disabled={locked} title={description} onClick={event => edit(row, event.currentTarget)}>{row.title}</Button>)}
    </div>}
  </>;
}
