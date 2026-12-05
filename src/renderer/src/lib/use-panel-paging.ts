import { useEffect, type RefObject } from 'react'

/** Keep part of the previous page in sight, even in a very short window. */
export function pageStep(panel: HTMLElement): number {
  return Math.max(panel.clientHeight - 120, panel.clientHeight / 2)
}

export function usePanelPaging(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const page = (direction: 1 | -1) => {
      const panel = ref.current
      if (!panel) return
      panel.scrollBy({
        top: direction * pageStep(panel),
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth'
      })
    }
    window.api.onScrollPageUp(() => page(-1))
    window.api.onScrollPageDown(() => page(1))
    return () => {
      window.api.removeScrollPageUpListener()
      window.api.removeScrollPageDownListener()
    }
  }, [ref])
}
