import { useEffect, useState } from "react"
import {
  articles,
  pathFor,
  routeFor,
  sampleWorld,
  sources,
  type ArticleId,
  type SourceId,
  type View,
  type World,
} from "@/world"

export type NavigationExpansion = {
  isOpen: (
    area: "wiki" | "space",
    group?: string,
    defaultOpen?: boolean
  ) => boolean
  setOpen: (area: "wiki" | "space", open: boolean, group?: string) => void
}

function revealNavigation(expanded: Record<string, boolean>, view: View) {
  if (view.area !== "wiki" && view.area !== "space") return expanded

  const menu = pathFor(view.world, view.area)
  const group =
    view.world === sampleWorld.id
      ? view.area === "wiki"
        ? articles[view.item as ArticleId]?.section
        : sources[view.item as SourceId]?.folder
      : undefined
  const folder = group && pathFor(view.world, view.area, group)
  const opened = { ...expanded }
  opened[menu] ??= true
  if (folder) opened[folder] ??= true
  return opened
}

export function viewKey(view: View) {
  return pathFor(view.world, view.area, view.item, view.version, view.selection)
}

export function useWorkbenchNavigation(worlds: World[], demo: boolean) {
  const [current, setCurrent] = useState(() => routeFor(location.hash, worlds, demo))
  const [openTabs, setOpenTabs] = useState<View[]>([current])
  const [expanded, setExpanded] = useState(() => revealNavigation({}, current))

  useEffect(() => {
    function follow() {
      const view = routeFor(location.hash, worlds, demo)
      setCurrent(view)
      setExpanded((state) => revealNavigation(state, view))
      setOpenTabs((tabs) =>
        tabs.some((tab) => viewKey(tab) === viewKey(view))
          ? tabs
          : [...tabs, view]
      )
    }
    window.addEventListener("hashchange", follow)
    return () => window.removeEventListener("hashchange", follow)
  }, [worlds, demo])

  const tabs = openTabs.filter((view) => view.world === current.world)
  const expansion: NavigationExpansion = {
    isOpen(area, group, defaultOpen = false) {
      return expanded[pathFor(current.world, area, group)] ?? defaultOpen
    },
    setOpen(area, open, group) {
      const key = pathFor(current.world, area, group)
      setExpanded((state) => ({ ...state, [key]: open }))
    },
  }

  function open(path: string) {
    location.hash = path
  }

  function close(path: string) {
    const index = tabs.findIndex((view) => viewKey(view) === path)
    if (index < 0 || tabs.length < 2) return
    if (path === viewKey(current))
      open(viewKey(tabs[index - 1] ?? tabs[index + 1]))
    setOpenTabs((views) => views.filter((view) => viewKey(view) !== path))
  }

  function move(path: string, before: string | null) {
    if (path === before) return
    setOpenTabs((views) => {
      const from = views.findIndex((view) => viewKey(view) === path)
      if (from < 0 || views[from].world !== current.world) return views

      const next = [...views]
      const [moving] = next.splice(from, 1)
      const to = before
        ? next.findIndex(
            (view) => view.world === moving.world && viewKey(view) === before
          )
        : next.findLastIndex((view) => view.world === moving.world) + 1
      if (to < 0 || to === from) return views
      next.splice(to, 0, moving)
      return next
    })
  }

  return { current, tabs, openTabs, open, close, move, expansion }
}
