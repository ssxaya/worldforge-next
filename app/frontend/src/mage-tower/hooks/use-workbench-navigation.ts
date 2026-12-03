import { useEffect, useState } from "react"
import { pathFor, routeFor, type View } from "@/mage-tower/world"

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
  const opened = { ...expanded }
  opened[menu] ??= true
  return opened
}

export function viewKey(view: View) {
  return pathFor(view.world, view.area, view.item, view.version, view.selection)
}

export function useWorkbenchNavigation() {
  const [current, setCurrent] = useState(() => routeFor(location.hash))
  const [openTabs, setOpenTabs] = useState<View[]>([current])
  const [expanded, setExpanded] = useState(() => revealNavigation({}, current))

  useEffect(() => {
    function follow() {
      const view = routeFor(location.hash)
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
  }, [])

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

  function open(path: string, replace = false) {
    if (!replace) {
      location.hash = path
      return
    }
    const previous = viewKey(current)
    const next = routeFor(path)
    const key = viewKey(next)
    history.pushState(null, '', path)
    setCurrent(next)
    setExpanded(state => revealNavigation(state, next))
    setOpenTabs(views => views.some(view => viewKey(view) === key)
      ? views.filter(view => viewKey(view) !== previous || previous === key)
      : views.map(view => viewKey(view) === previous ? next : view))
  }

  function close(path: string) {
    const index = tabs.findIndex((view) => viewKey(view) === path)
    if (index < 0 || tabs.length < 2) return
    const neighbor = tabs[index - 1] ?? tabs[index + 1]
    if (path === viewKey(current) && neighbor) open(viewKey(neighbor))
    setOpenTabs((views) => views.filter((view) => viewKey(view) !== path))
  }

  function move(path: string, before: string | null) {
    if (path === before) return
    setOpenTabs((views) => {
      const from = views.findIndex((view) => viewKey(view) === path)
      const moving = views[from]
      if (!moving || moving.world !== current.world) return views

      const next = [...views]
      next.splice(from, 1)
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

  return { current, openTabs, tabs, open, close, move, expansion }
}
