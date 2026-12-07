import { useState } from 'react';
import type { DirectoryEntry } from '../../../contracts/workspace-read.ts';
import { api } from '../api.ts';
import { DraftRelationshipGraph } from './draft-relationship-graph.tsx';
import { useDraftRelations } from './draft-relations.ts';
import { relationIds } from './draft-structure.tsx';
import { Page } from './workspace-pages.tsx';
import { Button } from './ui/button.tsx';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu.tsx';
import '../styles/ideation.css';

const positions = new Map();

export function LiveWorldGraph({ worldId, entries, active, revision, add }: {
  worldId: string; entries: DirectoryEntry[]; active: boolean; revision: number; add: (entries: DirectoryEntry[]) => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const visible = entries.filter(entry => entry.kind !== 'world' && !entry.folder && !entry.relationDefinition);
  const chosen = visible.filter(entry => selected.has(entry.id));
  const relations = useDraftRelations(visible, revision, active, () => undefined, async id => {
    const detail = await api.entry(worldId, id);
    return { ends: relationIds(detail), linked: detail.linked };
  });
  function includeSelected() { add(chosen); setSelected(new Set()); }
  return <Page title="关系图" actions={<Button size="sm" variant="outline" disabled={!chosen.length} onClick={includeSelected}>加入引用{chosen.length ? `（${chosen.length}）` : ''}</Button>}>
    <ContextMenu>
      <ContextMenuTrigger asChild><div>
        <DraftRelationshipGraph data={relations} locked={false} archived selection={selected} positions={positions} move={() => {}}
          typeLabel={row => row.kind === 'relation' ? '关系' : '条目'} edit={row => setSelected(previous => {
            const next = new Set(previous);
            if (next.has(row.id)) next.delete(row.id);
            else if (next.size < 12) next.add(row.id);
            return next;
          })} />
      </div></ContextMenuTrigger>
      <ContextMenuContent><ContextMenuItem disabled={!chosen.length} onSelect={includeSelected}>把所选条目加入引用</ContextMenuItem></ContextMenuContent>
    </ContextMenu>
  </Page>;
}
