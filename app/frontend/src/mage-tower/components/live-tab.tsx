import { forwardRef } from 'react';
import type { DirectoryEntry, WorldList, WorldSummary } from '../../../../contracts/workspace-read.ts';
import type { DirtyHandle } from '../../hooks/useDirtyGuard.ts';
import type { SettingSection, View } from '../world.ts';
import type { Quote } from './assistant-dock.tsx';
import { LiveFile, LiveSpace } from './live-space.tsx';
import { LiveDefinitions, LiveEntry, LiveHistory, LiveWikiIndex } from './live-wiki.tsx';
import { ReadStatus, WorldForm, WorldLanding, WorldOverview } from './live-world.tsx';
import { BlueprintTaskProgress, CollaborationStatus, LiveCollaborationSettings, LiveTasks, statuses } from './live-collaboration.tsx';
import { useLiveCollaboration } from '../hooks/use-collaboration.ts';
import { WorkspacePage } from './workspace-pages.tsx';

type TabProps = {
  tab: View;
  world?: WorldSummary;
  list?: WorldList;
  loading: boolean;
  error?: string;
  retry(): void;
  active: boolean;
  entries: DirectoryEntry[];
  revision: number;
  changed(): void;
  refresh(list: WorldList): void;
  navigate(path: string, replace?: boolean): void;
  pin(entry: DirectoryEntry): void;
  quote(value: Quote): void;
  begin(quote?: Quote): void;
  articleActions: HTMLElement | null;
  recent: View[];
};

export const LiveTab = forwardRef<DirtyHandle, TabProps>(function LiveTab({ tab, world, list, loading, error, retry, active, entries, revision, changed, refresh, navigate, pin, quote, begin, articleActions, recent }, ref) {
  const { area, item, version } = tab;
  const { view } = useLiveCollaboration();
  if (tab.world && !world) return <section className="reading-page live-panel">
    <ReadStatus loading={loading} error={error} retry={retry} />
    {!loading && !error && <p role="alert">没有找到这个世界。</p>}
  </section>;
  if (area === 'create') return <>
    <WorldForm ref={ref} world={world} list={list} active={active} revision={revision} refresh={refresh} navigate={navigate} begin={begin} />
    <BlueprintTaskProgress worldId={world?.id} />
  </>;
  if (area === 'settings') return <LiveCollaborationSettings ref={ref} section={item as SettingSection} worldId={world?.id} revision={revision} active={active} changed={changed} />;
  if (area === 'tasks') return <LiveTasks worldId={world?.id} selected={item === 'queue' ? undefined : item} />;
  if (!world) return <WorldLanding worlds={list?.worlds ?? []} loading={loading} error={error} retry={retry} expired={tab.expiredLink} />;
  if (area === 'home' || area === 'wiki' && item === 'overview') {
    const tasks = view?.tasks.filter(task => (task.conversation?.worldId ?? task.command?.worldId) === world.id);
    const latest = tasks?.at(-1);
    return <WorldOverview world={world} overview={area === 'wiki'} active={active} revision={revision} recent={recent}
      taskCount={tasks?.length} taskStatus={<CollaborationStatus />}
      task={latest && { id: latest.id, title: latest.title, status: statuses[latest.status] }} />;
  }
  const props = { worldId: tab.world, active, changed, revision, entries, navigate };
  if (area === 'wiki' && item === 'index') return <LiveWikiIndex ref={ref} {...props} />;
  if (area === 'wiki' && item === 'definitions') return <LiveDefinitions ref={ref} {...props} />;
  if (area === 'wiki' && item !== 'timeline') return <LiveEntry ref={ref} {...props} id={item} pin={pin} toolbar={articleActions} />;
  if (area === 'history') return <LiveHistory {...props} id={item === 'changes' ? undefined : item} />;
  if (area === 'space' && (item === 'files' || item === 'overview')) return <LiveSpace ref={ref} {...props} overview={item === 'overview'} />;
  if (area === 'space' && item !== 'checks') return <LiveFile ref={ref} {...props} id={item} initialVersion={version} focus={tab.selection} quote={quote} />;
  const heading = area === 'space' ? '检查' : '时间线';
  return <WorkspacePage title={heading}><p className="panel-empty">{heading}待接入。</p></WorkspacePage>;
});
