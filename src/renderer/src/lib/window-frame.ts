import { useAppStore } from './store/app'

/** Flush buffered stream text while it is being read and once when the window returns. */
export function createWindowFrame(commit: () => void) {
  let frame: number | null = null
  let timer: number | null = null
  let lastFlush = -Infinity
  function cancel() {
    if (frame !== null) window.cancelAnimationFrame(frame)
    if (timer !== null) window.clearTimeout(timer)
    frame = null
    timer = null
  }
  function flush() {
    cancel()
    lastFlush = performance.now()
    commit()
  }
  function nextFrame() {
    timer = null
    frame = window.requestAnimationFrame(flush)
  }
  const unsubscribe = useAppStore.subscribe((next, previous) => {
    if (next.mainWindowShown === previous.mainWindowShown) return
    if (next.mainWindowShown) flush()
    else cancel()
  })
  return {
    request(immediate = false, minIntervalMs = 0) {
      if (!useAppStore.getState().mainWindowShown) return
      if (immediate) return flush()
      if (frame !== null || timer !== null) return
      const remaining = lastFlush + minIntervalMs - performance.now()
      if (remaining > 0) timer = window.setTimeout(nextFrame, remaining)
      else nextFrame()
    },
    flush,
    cancel,
    dispose() {
      cancel()
      unsubscribe()
    }
  }
}
