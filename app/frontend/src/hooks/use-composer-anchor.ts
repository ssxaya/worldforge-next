import { useRef, useState } from "react"

// Keep the whole text area clickable, even when the action row wraps.
export function useComposerAnchor(matchWidth = false) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [placement, setPlacement] = useState({ sideOffset: 8, alignOffset: 0, width: 0 })
  function measure() {
    const rect = trigger.current?.getBoundingClientRect()
    const composer = trigger.current?.closest(".composer")?.getBoundingClientRect()
    if (rect && composer) setPlacement({
      sideOffset: rect.top - composer.top + (matchWidth ? 4 : 8),
      width: composer.width,
      alignOffset: composer.left - rect.left,
    })
  }
  const { width, ...offsets } = placement
  return { trigger, measure, placement: { ...offsets, style: matchWidth ? { width } : undefined } }
}
