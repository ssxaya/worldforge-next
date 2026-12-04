import { useSyncExternalStore } from "react"

const MOBILE_BREAKPOINT = 768

const mediaQuery = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`

function subscribe(change: () => void) {
  const media = window.matchMedia(mediaQuery)
  media.addEventListener("change", change)
  return () => media.removeEventListener("change", change)
}

export function useIsMobile() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(mediaQuery).matches,
    () => false
  )
}
