import type { DirectoryEntry } from '../../../contracts/workspace-read.ts';
import { useWorkspaceRead } from '../workspace-data.ts';

export type DraftStructureRow = Pick<DirectoryEntry, 'id' | 'title' | 'kind'> & {
  folder?: boolean; relationDefinition?: boolean; staged?: boolean; changed?: boolean;
};
export type RelationRead = { ends: string[][]; linked: Pick<DirectoryEntry, 'id' | 'title'>[] };
export type DraftRelations = ReturnType<typeof useDraftRelations>;

export function useDraftRelations(rows: DraftStructureRow[], revision: number, active: boolean,
  endpoints: (row: DraftStructureRow) => { source: string; target: string } | undefined,
  read: (id: string) => Promise<RelationRead>) {
  const entries = rows.filter(row => row.kind !== 'relation');
  const relations = rows.filter(row => row.kind === 'relation');
  const pending = relations.filter(row => !endpoints(row)).map(row => row.id);
  const loaded = useWorkspaceRead(pending.length ? JSON.stringify(pending) : '', async () => {
    const details = new Map<string, RelationRead>();
    for (let index = 0; index < pending.length; index += 8) {
      const ids = pending.slice(index, index + 8);
      const batch = await Promise.allSettled(ids.map(read));
      batch.forEach((result, index) => {
        if (result.status === 'fulfilled') details.set(ids[index]!, result.value);
      });
    }
    return details;
  }, active, revision);
  const names = new Map(rows.map(row => [row.id, row.title]));
  const edges = relations.flatMap(row => {
    const staged = endpoints(row);
    const detail = loaded.data?.get(row.id);
    if (!staged && !detail && loaded.loading) return [];
    const [source = [], target = []] = staged ? [[staged.source], [staged.target]] : detail?.ends ?? [];
    const labels = new Map(detail?.linked.map(item => [item.id, item.title]));
    const side = (ids: string[]) => ids.map(id => names.get(id) ?? labels.get(id) ?? '未列出条目').join('、') || '未指定';
    return [{ row, source: [...new Set(source)], target: [...new Set(target)], description: `${side(source)} → ${side(target)}` }];
  });
  const failed = !loaded.loading && pending.some(id => !loaded.data?.has(id));
  return { entries, edges, loading: loaded.loading, failed, retry: loaded.retry };
}
