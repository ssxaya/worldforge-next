import { ArrowRight, Plus } from 'lucide-react';
import type { DirectoryEntry } from '../../../contracts/workspace-read.ts';
import { useWorkspaceRead } from '../workspace-data.ts';
import { Button } from './ui/button.tsx';
import { DialogFooter } from './ui/dialog.tsx';

export type DraftStructureRow = Pick<DirectoryEntry, 'id' | 'title' | 'kind'> & {
  folder?: boolean; relationDefinition?: boolean; staged?: boolean; changed?: boolean;
};

type RelationRead = { ends: string[][]; linked: Pick<DirectoryEntry, 'id' | 'title'>[] };
type Relation = { row: DraftStructureRow; start: number[]; end: number[]; label: string };
const rowHeight = 42; // Matches the table row height in ideation.css.
const railWidth = 88;

function RelationArrow({ relation, lane, edit }: { relation: Relation; lane: number; edit(id: string): void }) {
  const { row, start, end, label } = relation;
  const first = Math.min(...start, ...end);
  const last = Math.max(...start, ...end);
  const right = railWidth - 3;
  const sources = start.map(y => end.includes(y) ? y - 7 : y);
  const top = Math.min(first, ...sources);
  const arms = [
    `M${lane} ${top}V${last}`,
    ...sources.map(y => `M${right - 8} ${y}H${lane}`),
    ...end.map(y => `M${lane} ${y}H${right}m-5 -4 5 4 -5 4`),
  ].join(' ');
  return <g className="draft-relation-arrow" role="button" tabIndex={0} aria-label={label}
    onClick={() => edit(row.id)} onKeyDown={event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      edit(row.id);
    }}>
    <title>{label}</title>
    <path className="draft-arrow-hit" d={arms} />
    <path className="draft-arrow-line" d={arms} />
    {sources.map(y => <circle key={y} cx={right - 8} cy={y} r={2.2} />)}
  </g>;
}

export function DraftStructureTable({ rows, revision, endpoints, readRelation, typeLabel, stateLabel, edit, addEntry, addRelation, hasChanges, saving, finish }: {
  rows: DraftStructureRow[]; revision: number;
  endpoints(row: DraftStructureRow): { source: string; target: string } | undefined;
  readRelation(id: string): Promise<RelationRead>;
  typeLabel(row: DraftStructureRow): string; stateLabel(row: DraftStructureRow): string;
  edit(id: string): void; addEntry(): void; addRelation(): void;
  hasChanges: boolean; saving: boolean; finish(): void;
}) {
  const entries = rows.filter(row => row.kind !== 'relation');
  const relations = rows.filter(row => row.kind === 'relation');
  const pendingReads = relations.filter(row => !endpoints(row)).map(row => row.id);
  const loaded = useWorkspaceRead(pendingReads.length ? JSON.stringify(pendingReads) : '', async () => {
    const details = new Map<string, RelationRead>();
    for (let index = 0; index < pendingReads.length; index += 8) {
      const ids = pendingReads.slice(index, index + 8);
      const batch = await Promise.allSettled(ids.map(readRelation));
      batch.forEach((result, index) => {
        if (result.status === 'fulfilled') details.set(ids[index]!, result.value);
      });
    }
    return details;
  }, true, revision);
  const names = new Map(rows.map(row => [row.id, row.title]));
  const rowCenters = new Map(entries.map((row, index) => [row.id, (index + 0.5) * rowHeight]));
  const centers = (ids: string[]) => [...new Set(ids)].flatMap(id => {
    const y = rowCenters.get(id);
    return y === undefined ? [] : [y];
  });
  const arrows: Relation[] = [];
  const unlinked: Relation[] = [];
  for (const row of relations) {
    const staged = endpoints(row);
    const detail = loaded.data?.get(row.id);
    if (!staged && !detail && loaded.loading) continue;
    const [source = [], target = []] = staged ? [[staged.source], [staged.target]] : detail?.ends ?? [];
    const labels = new Map(detail?.linked.map(item => [item.id, item.title]));
    const side = (ids: string[]) => ids.map(id => names.get(id) ?? labels.get(id) ?? '未列出条目').join('、') || '未指定';
    const label = `编辑关系 ${row.title}${source.length || target.length ? `：${side(source)} → ${side(target)}` : ''}`;
    const relation = { row, start: centers(source), end: centers(target), label };
    (relation.start.length && relation.end.length ? arrows : unlinked).push(relation);
  }
  const height = entries.length * rowHeight;
  const relationButton = ({ row, label }: Relation) => <Button key={row.id} variant="outline" size="xs"
    aria-label={label} onClick={() => edit(row.id)}><ArrowRight />{row.title}</Button>;
  return <>
    <div className="draft-table-view" inert={saving}>
    <div className="draft-table-actions">
      <Button size="sm" variant="outline" disabled={!entries.some(row => row.kind === 'entry' && !row.relationDefinition)} onClick={addRelation}>
        <ArrowRight />添加关系
      </Button>
      <Button size="sm" autoFocus onClick={addEntry}><Plus />新建条目</Button>
    </div>
    {entries.length > 0 ? <div className="draft-table-scroll">
      <div className="draft-table-grid">
        <div className="draft-relation-rail" aria-label="关系连线">
          <div className="draft-relation-heading">关系</div>
          <svg viewBox={`0 0 ${railWidth} ${height}`} height={height} preserveAspectRatio="none" aria-label="条目间关系">
            {arrows.map((relation, index) => <RelationArrow key={relation.row.id} relation={relation}
              lane={railWidth - 21 - 9 * (index % 6)} edit={edit} />)}
          </svg>
        </div>
        <table className="draft-entry-table" aria-label="条目表格">
          <thead><tr><th scope="col">条目</th><th scope="col">类型</th><th scope="col">操作</th></tr></thead>
          <tbody>{entries.map(row => <tr key={row.id}>
            <th scope="row"><span title={row.title}>{row.title}</span>{stateLabel(row) && <small>{stateLabel(row)}</small>}</th>
            <td>{typeLabel(row)}</td>
            <td><Button size="xs" variant="ghost" aria-label={`编辑 ${row.title}`} onClick={() => edit(row.id)}>编辑</Button></td>
          </tr>)}</tbody>
        </table>
      </div>
    </div> : <p className="draft-table-empty">还没有条目</p>}
    {loaded.loading && <p className="draft-muted" role="status">正在读取关系…</p>}
    {unlinked.length > 0 && <div className="draft-relation-fallback">
      <span className="draft-muted">未能连线的关系</span>{unlinked.map(relationButton)}
    </div>}
    {arrows.length > 6 && <details className="draft-muted"><summary>查看全部连线关系</summary>
      <div className="draft-relation-fallback">{arrows.map(relationButton)}</div>
    </details>}
    </div>
    <DialogFooter>
      <Button variant={hasChanges ? 'default' : 'outline'} disabled={saving} onClick={finish}>
        {saving ? '保存中…' : hasChanges ? '保存并完成' : '完成'}
      </Button>
    </DialogFooter>
  </>;
}
