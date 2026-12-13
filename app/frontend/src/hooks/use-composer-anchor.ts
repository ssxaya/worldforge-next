import { useRef, useState } from "react"

// Keep the whole text area clickable, even when the action row wraps.
export function useComposerAnchor() {
  const trigger = useRef<HTMLButtonElement>(null)
  const [placement, setPlacement] = useState({ sideOffset: 8, alignOffset: 0 })
  function measure() {
    const rect = trigger.current?.getBoundingClientRect()
    const composer = trigger.current?.closest(".composer")?.getBoundingClientRect()
    if (rect && composer) setPlacement({
      sideOffset: rect.top - composer.top + 8,
      alignOffset: composer.left - rect.left,
    })
  }
  return { trigger, measure, placement }
}
