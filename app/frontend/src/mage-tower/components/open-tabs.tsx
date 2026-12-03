import { useLayoutEffect, useRef, useState, type PointerEvent } from "react"
import {
  BookOpen,
  ClipboardList,
  FileText,
  Folder,
  History,
  House,
  Settings,
  SquarePen,
  X,
} from "lucide-react"
import { Button } from "@/mage-tower/components/ui/button"
import { TabsList, TabsTrigger } from "@/mage-tower/components/ui/tabs"
import { viewKey } from "@/mage-tower/hooks/use-workbench-navigation"
import { viewTitle, type View } from "@/mage-tower/world"

const areaIcons = {
  home: House,
  tasks: ClipboardList,
  history: History,
  wiki: BookOpen,
  space: Folder,
  create: SquarePen,
  settings: Settings,
}

type Drop = { from: string; before: string | null }
type Drag = {
  from: string
  pointer: number
  startX: number
  x: number
  y: number
  moved: boolean
}

export function OpenTabs({
  tabs,
  current,
  select,
  close,
  move,
  labelFor = viewTitle,
}: {
  tabs: View[]
  current: string
  select: (key: string) => void
  close: (key: string) => void
  move: (key: string, before: string | null) => void
  labelFor?: (view: View) => string
}) {
  const strip = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const frame = useRef(0)
  const ignoreClick = useRef(false)
  const refocus = useRef<HTMLButtonElement | null>(null)
  const [drop, setDrop] = useState<Drop | null>(null)

  useLayoutEffect(() => {
    const viewport = strip.current
    const tab = active.current
    if (!viewport || !tab) return

    const revealTab = () => {
      const bounds = viewport.getBoundingClientRect()
      const tabBounds = tab.getBoundingClientRect()
      if (tabBounds.left < bounds.left) {
        viewport.scrollLeft += tabBounds.left - bounds.left
      } else if (tabBounds.right > bounds.right) {
        viewport.scrollLeft += tabBounds.right - bounds.right
      }
    }
    revealTab()
    const observer = new ResizeObserver(revealTab)
    observer.observe(viewport)
    observer.observe(tab)
    return () => observer.disconnect()
  }, [current, tabs.length])

  useLayoutEffect(() => {
    const trigger = refocus.current
    refocus.current = null
    trigger?.focus()
  }, [tabs])

  useLayoutEffect(() => () => cancelAnimationFrame(frame.current), [])

  function hitTest(gesture: Drag, viewport: HTMLDivElement): Drop | null {
    const { top, bottom, left, right } = viewport.getBoundingClientRect()
    if (
      gesture.y < top - 24 ||
      gesture.y > bottom + 24 ||
      gesture.x < left - 24 ||
      gesture.x > right + 24
    )
      return null

    const before = Array.from(
      viewport.querySelectorAll<HTMLElement>("[data-tab-key]")
    ).find((tab) => {
      const { left, width } = tab.getBoundingClientRect()
      return gesture.x < left + width / 2
    })
    return { from: gesture.from, before: before?.dataset.tabKey ?? null }
  }

  function trackDrag() {
    const gesture = drag.current
    const viewport = strip.current
    if (!gesture || !viewport) return
    const target = hitTest(gesture, viewport)
    if (target) {
      const { left, right } = viewport.getBoundingClientRect()
      const edge = 36
      const forward = Math.min(
        1,
        Math.max(0, (gesture.x - (right - edge)) / edge)
      )
      const back = Math.min(1, Math.max(0, (left + edge - gesture.x) / edge))
      viewport.scrollLeft += 14 * (forward - back)
    }
    const next = hitTest(gesture, viewport)
    setDrop((current) =>
      current?.before === next?.before && current?.from === next?.from
        ? current
        : next
    )
    frame.current = requestAnimationFrame(trackDrag)
  }

  function updateDrag(event: PointerEvent<HTMLButtonElement>) {
    const gesture = drag.current
    if (!gesture || gesture.pointer !== event.pointerId) return
    gesture.x = event.clientX
    gesture.y = event.clientY
    if (!gesture.moved && Math.abs(gesture.x - gesture.startX) >= 5) {
      gesture.moved = true
      ignoreClick.current = true
      trackDrag()
    }
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    const gesture = drag.current
    if (!gesture || gesture.pointer !== event.pointerId) return
    drag.current = null
    cancelAnimationFrame(frame.current)
    setDrop(null)
    if (event.type === "pointerup" && gesture.moved && strip.current) {
      gesture.x = event.clientX
      gesture.y = event.clientY
      const target = hitTest(gesture, strip.current)
      if (target) move(target.from, target.before)
    }
  }

  return (
    <div className="open-tabs-scroll" ref={strip}>
      <TabsList
        aria-label="打开的工作页签"
        variant="line"
        className="open-tabs"
      >
        {tabs.map((view, index) => {
          const key = viewKey(view)
          const label = labelFor(view)
          const Icon =
            view.area === "space" &&
            view.item !== "files" &&
            view.item !== "checks"
              ? FileText
              : areaIcons[view.area]
          const target =
            drop?.before === key
              ? "before"
              : drop?.before === null && index === tabs.length - 1
                ? "after"
                : undefined
          return (
            <div
              key={key}
              ref={key === current ? active : undefined}
              className="open-tab"
              data-active={key === current}
              data-tab-key={key}
              data-dragged={drop?.from === key || undefined}
              data-drop={target}
            >
              <TabsTrigger
                value={key}
                title={tabs.length > 1 ? `${label} · 拖动排序` : label}
                aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"
                onPointerDown={(event) => {
                  ignoreClick.current = false
                  const touchScroll =
                    event.pointerType === "touch" &&
                    !(
                      event.target instanceof Element &&
                      event.target.closest(".tab-icon")
                    )
                  if (
                    touchScroll ||
                    event.button !== 0 ||
                    event.ctrlKey ||
                    drag.current ||
                    tabs.length < 2
                  )
                    return
                  const x = event.clientX
                  drag.current = {
                    from: key,
                    pointer: event.pointerId,
                    startX: x,
                    x,
                    y: event.clientY,
                    moved: false,
                  }
                  event.currentTarget.setPointerCapture(event.pointerId)
                }}
                onPointerMove={updateDrag}
                onPointerUp={finishDrag}
                onPointerCancel={finishDrag}
                onLostPointerCapture={finishDrag}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  if (
                    event.ctrlKey ||
                    (event.detail > 0 && ignoreClick.current)
                  )
                    return
                  if (event.detail > 0)
                    event.currentTarget.focus({ preventScroll: true })
                  if (current !== key) select(key)
                }}
                onKeyDown={(event) => {
                  if (event.key === "Delete" && tabs.length > 1) {
                    event.preventDefault()
                    close(key)
                  }
                  if (!event.altKey || !event.shiftKey) return
                  const left = event.key === "ArrowLeft"
                  if (
                    (!left && event.key !== "ArrowRight") ||
                    !tabs[index + (left ? -1 : 1)]
                  )
                    return
                  event.preventDefault()
                  refocus.current = event.currentTarget
                  const before = tabs[index + (left ? -1 : 2)]
                  move(key, before ? viewKey(before) : null)
                }}
              >
                <span className="tab-icon">
                  <Icon />
                </span>
                <span>{label}</span>
              </TabsTrigger>
              {tabs.length > 1 && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="tab-dismiss"
                  aria-label={`关闭页签 ${label}`}
                  onClick={() => close(key)}
                >
                  <X />
                </Button>
              )}
            </div>
          )
        })}
      </TabsList>
    </div>
  )
}
