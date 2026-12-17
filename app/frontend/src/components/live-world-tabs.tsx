import type { Ref } from "react"
import type { DirectoryEntry } from "../../../contracts/workspace-read"
import type { DirtyHandle } from "@/hooks/useDirtyGuard"
import { viewKey } from "@/hooks/use-workbench-navigation"
import type { Resource } from "../../../contracts/workspace"
import { LiveFile, LiveSpace, type ResourceQuote } from "@/components/live-space"
import { LiveDefinitions, LiveEntry, LiveHistory, LiveWikiIndex } from "@/components/live-wiki"
import { SpaceOverview, TimelinePage, WorldOverview } from "@/components/workspace-pages"
import { LiveWorldGraph } from "./live-world-graph"
import { LiveWorldChecks } from "./live-world-checks"
import { TabsContent } from "@/components/ui/tabs"
import { pathFor, type View, type World } from "@/world"
import "@/styles/live-controls.css"
import "@/styles/wiki-controls.css"
import type { Quote } from "@/hooks/use-creation-chat"

export function isLiveWorldTab(view: View) {
  return view.world && ["wiki", "space", "history"].includes(view.area)
}

export function LiveWorldTab({ view, world, active, revision, entries, files, toolbar, navigate, scroll, editorRef, quote, quoteObjects, pin }: {
  view: View; world: World; active: boolean; revision: number; entries: DirectoryEntry[]; files?: Resource[];
  toolbar: HTMLElement | null; navigate(path: string): void;
  scroll: Ref<HTMLDivElement>; editorRef: Ref<DirtyHandle>; quote(value: Quote | ResourceQuote): void; pin(entry: DirectoryEntry): void;
  quoteObjects(entries: DirectoryEntry[]): void;
}) {
  const { world: worldId, area, item } = view
  const common = { active, revision, worldId }
  const wiki = { ...common, entries, navigate }
  let page
  if (area === "wiki") {
    if (item === "timeline") page = <TimelinePage />
    else if (item === "graph") page = <LiveWorldGraph {...common} entries={entries} add={quoteObjects} />
    else if (item === "overview") page = <WorldOverview world={world} />
    else if (item === "index") page = <LiveWikiIndex ref={editorRef} {...wiki} />
    else if (item === "definitions") page = <LiveDefinitions ref={editorRef} {...wiki} />
    else page = <LiveEntry ref={editorRef} {...wiki} id={item} toolbar={toolbar} pin={pin} quote={quote} />
  } else if (area === "space") {
    if (item === "checks") page = <LiveWorldChecks {...common} />
    else if (item === "overview") page = <SpaceOverview world={world} files={files} />
    else if (item === "files") page = <LiveSpace ref={editorRef} {...common} worldName={world.name} overview={false} />
    else page = <LiveFile ref={editorRef} {...common} id={item} initialVersion={view.version} focus={view.selection} quote={quote} />
  } else page = <LiveHistory {...common} selected={view.version} entries={entries} id={item === "changes" ? undefined : item} />
  return <TabsContent forceMount value={viewKey(view)} hidden={!active}
    className="workspace-scroll live-tab" ref={active ? scroll : undefined}>{page}</TabsContent>
}
