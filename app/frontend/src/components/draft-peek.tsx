import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import type { EntryDetail } from '../../../contracts/workspace-read.ts';
import type { DraftStructureChanges } from '../../../client/wiki.ts';
import { api } from '../api.ts';
import { useLanguage } from '../language.tsx';
import { entryNotes, useWorkspaceRead, workspaceState } from '../workspace-data.ts';
import { formatWikiValue } from '../WikiFields.tsx';
import { isDraftEditableField } from './draft-entry-fields.ts';
import { DraftBrowser, type BrowserRow } from './draft-browser.tsx';
import { Button } from './ui/button.tsx';
import { ReadStatus } from './live-workspace.tsx';

export type PeekLink = { id: string; title: string; label: string; incoming: boolean };

export function PeekBrowser({ overview, network, rows, label, actions, locked, links, detail, empty }: {
  overview?: ReactNode; network?: ReactNode; rows: BrowserRow[]; label: string; actions?: ReactNode; locked?: boolean; empty?: ReactNode;
  links(id: string): PeekLink[];
  detail(id: string): ReactNode;
}) {
  const { t } = useLanguage();
  const [path, setPath] = useState<string[]>([]);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const origin = useRef<HTMLDivElement>(null);
  const current = overview ? undefined : rows.find(row => row.id === path.at(-1));
  const restore = () => {
    setPath([]);
    requestAnimationFrame(() => (trigger.current?.isConnected ? trigger.current : origin.current)?.focus({preventScroll:true}));
  };
  useLayoutEffect(() => {
    if (!current && path.length) {
      if (overview) setPath([]);
      else restore();
    }
    if (current && heading.current) {
      heading.current.parentElement!.scrollTop = 0;
      heading.current.focus({preventScroll:true});
      heading.current.scrollIntoView({block:'nearest'});
    }
  }, [current?.id]);
  const edges = current ? links(current.id) : [];
  return <div className="dw-container">
    <div className="dw-split" data-peek={!!current} ref={origin} tabIndex={-1}>
      {overview ? <div className="dw-overview">{overview}</div> : <DraftBrowser rows={rows} label={label} actions={actions} locked={locked} selected={current?.id} empty={empty}
        open={(id, button) => { trigger.current = button; setPath([id]); }} />}
      {!current && network}
      {current && <aside className="dw-peek" aria-label={t('dwDetail')} onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.preventDefault(); event.stopPropagation(); restore();
        }
      }}>
        <div className="dw-peek-head">
          <Button size="xs" variant="ghost" onClick={() => path.length > 1 ? setPath(path.slice(0,-1)) : restore()}>
            <ArrowLeft/>{t('dwBack')}</Button>
          <span>{current.type}</span>
          <Button size="icon-xs" variant="ghost" aria-label={t('dwClose')} onClick={restore}><X/></Button>
        </div>
        <h3 ref={heading} tabIndex={-1}>{current.title}</h3>
        {detail(current.id)}
        {edges.length > 0 && <section className="dw-edges"><h4>{t('dwLinks')}</h4>
          {edges.map((edge,i) => <Button variant="ghost" key={i} disabled={current.id === edge.id}
            onClick={() => setPath([...path,edge.id])}>
            {edge.incoming ? <ArrowLeft/> : <ArrowRight/>}<small>{edge.label}</small>{edge.title}
          </Button>)}
        </section>}
      </aside>}
    </div>
  </div>;
}

export function DraftProperties({ fields }: { fields: {name:string; value:string}[] }) {
  return fields.length ? <dl className="dw-properties">{fields.map(({name,value}, i) =>
    <div key={i}><dt>{name}</dt><dd>{value}</dd></div>)}</dl> : null;
}

export function StoredContent({ worldId, id, revision, root, changes }: {
  worldId:string; id:string; revision:number; root?:EntryDetail; changes?:DraftStructureChanges;
}) {
  const {t} = useLanguage();
  const staged = changes?.items.find(item => item.id === id);
  const remote = useWorkspaceRead(worldId && !staged ? [worldId,id,revision].join(':') : '',async () => {
    const entry = await api.entry(worldId,id);
    return {entry, notes:await entryNotes(entry)};
  });
  if (!staged && !remote.data) return <ReadStatus {...remote}/>;
  const source = remote.data?.entry ?? root;
  const state = source && workspaceState(source);
  const values = {...(staged?.kind === 'entry' ? staged.fields : remote.data?.entry.object.fields)};
  for (const change of changes?.updates[id]?.changes ?? []) if (change.type === 'object.update') {
    Object.assign(values,change.set);
    for (const key of change.unset ?? []) delete values[key];
  }
  const defs = new Map(state?.definitions.map(field => [field.id,field]));
  for (const definition of changes?.fields ?? []) defs.set(definition.id,{ ...definition,version:definition.observedVersion ?? 0 });
  return <>
    <DraftProperties fields={[...defs.values()].filter(isDraftEditableField).flatMap(field =>
      (values[field.id] ?? []).map(value => ({name:field.name,value:field.type === 'json' || !state ?
        JSON.stringify(value) : formatWikiValue(state,field,value)})))} />
    <p className="dw-body">{remote.data?.notes || t('dwNoBody')}</p>
  </>;
}
