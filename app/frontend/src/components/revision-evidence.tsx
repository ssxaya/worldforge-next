import {useLanguage} from '../language.tsx';
import { useState } from 'react';
import { resourceText } from '../../../client/wiki.ts';
import type { WorldEvidence } from '../../../contracts/world-agent.ts';
import { api } from '../api.ts';
import { emptyState, useWorkspaceRead } from '../workspace-data.ts';
import { pathFor } from '../world.ts';
import { Button } from './ui/button.tsx';

export function RevisionEvidence({ source, label }: { source: WorldEvidence; label?: string }) {
  const {t}=useLanguage();
  const { worldId, objectId, resourceId, version, start, end, excerpt } = source;
  const [open, setOpen] = useState(false);
  const context = useWorkspaceRead(open && objectId ? JSON.stringify([worldId,resourceId,version,start,end]) : '', async () => {
    const saved = await api.resourceVersion(worldId,resourceId,version);
    const text = resourceText({...emptyState,resourceVersions:[saved]},resourceId,version);
    if (text.slice(start,end) !== excerpt) throw new Error('该版本的原文与引文位置不符。');
    return {before:text.slice(Math.max(0,start-100),start),after:text.slice(end,end+100)};
  });
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{label && label + ' · '}{objectId ? t('wikiBody') : source.path} · v{version} · {t('range',{start:start+1,end})}</summary>
    <blockquote className="live-notes whitespace-pre-wrap">{context.data?.before}<mark>{excerpt}</mark>{context.data?.after}</blockquote>
    {context.error && <Button variant="outline" size="sm" onClick={context.retry}>{t('recheck')}</Button>}
    <a className="source-link" href={objectId ? pathFor(worldId,'wiki',objectId) : pathFor(worldId,'space',resourceId,version,source)}
      target="_blank" rel="noreferrer">{t(objectId?'openEntry':'locate')}</a>
  </details>;
}
