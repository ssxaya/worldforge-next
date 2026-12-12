import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { DraftGraphDots } from './draft-graph-dots.tsx';
import type { DraftRelations, DraftStructureRow } from './draft-relations.ts';
import { Button } from './ui/button.tsx';
import { constrainGraphBox, graphInset, useDraftGraphDrag, type GraphBox } from './use-draft-graph-drag.ts';

const baseWidth = 548;
const referenceViewportWidth = 720;
const nodeWidth = 116;
const nodeHeight = 38;
const rowGap = 72;
// Keep the same coordinate frame for draggable relationship positions saved by older versions.
const relationWidth = 108;
const relationHeight = 24;
type Node = GraphBox & { row: DraftStructureRow; left: boolean };

// Keep the identifying part of titles that share the same shortened prefix.
function graphLabels(rows: DraftStructureRow[]) {
  const groups = new Map<string, string[][]>();
  const labels = new Map<string, string>();
  for (const { title } of rows) {
    const chars = Array.from(title);
    if (chars.length <= 7) continue;
    const prefix = chars.slice(0, 6).join('');
    const group = groups.get(prefix) ?? [];
    group.push(chars);
    groups.set(prefix, group);
  }
  for (const [prefix, group] of groups) {
    if (group.length === 1) {
      labels.set(group[0]!.join(''), prefix + '…');
      continue;
    }
    let offset = 6;
    while (group[0]![offset] && group.every(chars => chars[offset] === group[0]![offset])) offset++;
    for (const chars of group) {
      const start = Math.min(offset, chars.length - 4);
      const end = start + 4 < chars.length ? chars.slice(start, start + 3).join('') + '…' : chars.slice(start).join('');
      labels.set(chars.join(''), chars.slice(0, 2).join('') + '…' + end);
    }
  }
  return (title: string) => labels.get(title) ?? title;
}

function rescaleX(x: number, boxWidth: number, fromWidth: number, toWidth: number) {
  const insetWidth = boxWidth + 2 * graphInset;
  const scale = (toWidth - insetWidth) / (fromWidth - insetWidth);
  return graphInset + (x - graphInset) * scale;
}

function layout({ entries, edges }: DraftRelations, width: number) {
  const nodes = new Map<string, Node>();
  const available = new Map(entries.map(row => [row.id, row]));
  const counts = [0, 0];
  function place(id: string, left: boolean) {
    const row = available.get(id);
    if (!row || nodes.has(id)) return;
    const lane = left ? 0 : 1;
    const y = 18 + counts[lane]! * rowGap;
    counts[lane]! += 1;
    nodes.set(id, { row, left, x: left ? 12 : width - 12 - nodeWidth, y, width: nodeWidth, height: nodeHeight });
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

function branch(node: GraphBox, hub: { x: number; y: number }, target: boolean) {
  const center = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
  const dx = hub.x - center.x, dy = hub.y - center.y;
  const horizontal = Math.abs(dx) >= node.width / 2 || Math.abs(dy) < node.height / 2;
  const direction = (horizontal ? dx : dy) >= 0 ? 1 : -1;
  const offset = target ? 7 : -7;
  const port = horizontal ? { x: center.x + direction * node.width / 2, y: center.y + offset }
    : { x: center.x + offset, y: center.y + direction * node.height / 2 };
  const bend = Math.min(56, Math.abs(horizontal ? hub.x - port.x : hub.y - port.y) * 0.55) * direction;
  const nodeCurve = { x: port.x + (horizontal ? bend : 0), y: port.y + (horizontal ? 0 : bend) };
  const hubCurve = { x: hub.x - (horizontal ? bend : 0), y: hub.y - (horizontal ? 0 : bend) };
  const [start, first, second, end] = target ? [hub, hubCurve, nodeCurve, port] : [port, nodeCurve, hubCurve, hub];
  return `M${start.x} ${start.y} C${first.x} ${first.y} ${second.x} ${second.y} ${end.x} ${end.y}`;
}

function DragSurface({ x, y, width, height }: GraphBox) {
  return <foreignObject x={x} y={y} width={width} height={height} aria-hidden="true">
    <div className="draft-graph-drag-surface" data-graph-handle="" />
  </foreignObject>;
}

export function DraftRelationshipGraph({ data, edit, locked, archived, typeLabel, positions, move, selection }: {
  data: DraftRelations; locked: boolean; archived: boolean;
  edit(row: DraftStructureRow, trigger: HTMLElement | SVGElement): void;
  typeLabel(row: DraftStructureRow): string;
  positions: ReadonlyMap<string, { x: number; y: number }>;
  move(id: string, point: { x: number; y: number }): void;
  selection?: ReadonlySet<string>;
}) {
  const marker = useId();
  const canvas = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [highlight, setHighlight] = useState('');
  const hasEntries = data.entries.length > 0;
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const measure = () => setViewportWidth(element.clientWidth);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasEntries]);
  // Allow more room for the layout on wide canvases while keeping the cards at the same scale.
  const width = Math.max(baseWidth, Math.ceil(viewportWidth * baseWidth / referenceViewportWidth));
  const nodes = layout(data, width);
  const nodeLabel = graphLabels(data.entries);
  const edgeLabel = graphLabels(data.edges.map(edge => edge.row));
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
  const movable = !locked && !archived;
  const drag = useDraftGraphDrag(width, height, movable, (id, box) => {
    move(id, { x: rescaleX(box.x, box.width, width, baseWidth), y: box.y });
  });
  const position = (id: string, box: GraphBox) => {
    if (drag.preview?.id === id) return drag.preview.box;
    const stored = positions.get(id);
    if (!stored) return box;
    const x = rescaleX(stored.x, box.width, baseWidth, width);
    return constrainGraphBox(box, { x, y: stored.y }, width, height);
  };
  const action = selection ? '选择' : archived ? '查看' : '编辑';
  const interaction = (row: DraftStructureRow, label: string, box: GraphBox) => ({
    ...drag.capture(row.id, box),
    role: 'button', tabIndex: locked ? -1 : 0, 'aria-disabled': locked,
    'aria-keyshortcuts': movable ? 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight' : undefined,
    'aria-pressed': selection?.has(row.id),
    'data-dragging': drag.preview?.id === row.id,
    'aria-label': label, onClick: (event: React.MouseEvent<SVGElement>) => { if (!locked) edit(row, event.currentTarget); },
    onKeyDown: (event: KeyboardEvent<SVGGElement>) => {
      if (drag.keyDown(event, row.id, box) || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      if (!locked) edit(row, event.currentTarget);
    },
    onFocus: () => setHighlight(row.id), onBlur: () => setHighlight(''),
  });
  if (!nodes.size && !relations.length && !data.loading) return <p className="draft-table-empty">还没有条目或关系。</p>;
  return <>
    {hasEntries && <div ref={canvas} className="draft-graph-scroll" role="region" aria-label="条目关系图" tabIndex={0}>
      <svg className="draft-graph" viewBox={`0 0 ${width} ${height}`} aria-label="条目和关系的方向" onPointerLeave={() => setHighlight('')}>
        <DraftGraphDots width={width} height={height} dragged={drag.preview?.box} />
        <defs><marker id={marker} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M1 1l7 4-7 4" fill="none" stroke="context-stroke" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </marker></defs>
        {tags.map(edge => {
          const box = position(edge.row.id, { x: (width - relationWidth) / 2, y: edge.y - relationHeight / 2, width: relationWidth, height: relationHeight });
          const hub = { x: box.x + relationWidth / 2, y: box.y + relationHeight / 2 };
          const label = edgeLabel(edge.row.title);
          const labelWidth = Math.max(28, Array.from(label).length * 14 + 8);
          const lines = [
            ...edge.source.map(node => ({ node, target: false })),
            ...edge.target.map(node => ({ node, target: true })),
          ];
          return <g key={edge.row.id} className="draft-graph-edge" data-highlighted={highlight === edge.row.id || drag.preview?.id === edge.row.id ||
            [...edge.source, ...edge.target].some(node => node.row.id === highlight || node.row.id === drag.preview?.id)} onPointerEnter={() => setHighlight(edge.row.id)}
            {...interaction(edge.row, `${action}关系 ${edge.row.title}：${edge.description}`, box)}>
            <title>{`${edge.row.title}：${edge.description}`}</title>
            {lines.map(({ node, target }) => {
              const line = branch(position(node.row.id, node), hub, target);
              return <g key={`${target ? 'target' : 'source'}:${node.row.id}`}>
                <path className="draft-graph-line" d={line} markerEnd={target ? `url(#${marker})` : undefined} />
                <path className="draft-graph-line-hit" d={line} />
              </g>;
            })}
            <text className="draft-graph-edge-label" x={hub.x} y={hub.y - 5} textAnchor="middle">{label}</text>
            {movable && <DragSurface x={hub.x - labelWidth / 2} y={hub.y - 22} width={labelWidth} height={24} />}
          </g>;
        })}
        {[...nodes.values()].map(({ row, ...node }) => {
          const { x, y } = position(row.id, node);
          return <g key={row.id} className="draft-graph-node" onPointerEnter={() => setHighlight(row.id)}
            {...interaction(row, `${action} ${row.title}`, { x, y, width: nodeWidth, height: nodeHeight })}>
            <title>{row.title}</title>
            <rect data-graph-card="" x={x} y={y} width={nodeWidth} height={nodeHeight} rx="8" />
            <text x={x + 10} y={y + 16}>{nodeLabel(row.title)}</text>
            <text x={x + 10} y={y + 29} className="draft-graph-type">{row.staged || row.changed ? '待保存' : typeLabel(row)}</text>
            {movable && <DragSurface x={x} y={y} width={nodeWidth} height={nodeHeight} />}
          </g>;
        })}
      </svg>
    </div>}
    {data.loading && <p className="draft-muted" role="status">正在读取关系…</p>}
    {relations.some(edge => !edge.connected) && <div className="draft-relation-fallback">
      <span className="draft-muted">未在图中连线</span>{relations.filter(edge => !edge.connected).map(({ row, description }) =>
        <Button key={row.id} variant="outline" size="xs" disabled={locked} title={description} onClick={event => edit(row, event.currentTarget)}>{row.title}</Button>)}
    </div>}
  </>;
}
