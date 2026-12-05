import type { BrowserWindow } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'

interface ManagedWindow {
  title: string
  primary: boolean
  /** Native opacity to restore when the last desktop capture finishes. */
  opacityAfterCapture?: number
}

let stealthEnabled = true
const windows = new Map<BrowserWindow, ManagedWindow>()
let activeCaptures = 0
let hiddenSince = 0

/** A settings change or a soft-hide during capture still takes effect on restore. */
export function setWindowOpacity(window: BrowserWindow, opacity: number): void {
  const entry = windows.get(window)
  if (entry?.opacityAfterCapture !== undefined) entry.opacityAfterCapture = opacity
  else window.setOpacity(opacity)
}

/** AppKit can keep drawing a fading panel after isVisible() turns false.
 * Make the frame it fades out transparent, even for a screenshot taken immediately after hide. */
export function hideWindowWithoutFade(window: BrowserWindow): void {
  const opacity = process.platform === 'darwin' && window.isVisible() ? window.getOpacity() : 0
  if (opacity > 0) window.setOpacity(0)
  try {
    window.hide()
  } finally {
    if (opacity > 0 && !window.isDestroyed()) window.setOpacity(opacity)
  }
}

function hideFromCapture(window: BrowserWindow, entry: ManagedWindow): void {
  entry.opacityAfterCapture = window.getOpacity()
  if (entry.opacityAfterCapture !== 0) window.setOpacity(0)
}

/** Conceal only the app's native windows while the OS reads the desktop.
 * Their positions, keyboard focus, normal show/hide state and shortcuts stay live. */
export async function withWindowsHiddenForCapture<T>(
  { signal, refreshRate }: { signal: AbortSignal; refreshRate: number },
  read: () => Promise<T>
): Promise<T> {
  signal.throwIfAborted()
  let released = false
  const release = () => {
    if (released) return
    released = true
    if (--activeCaptures > 0) return
    for (const [window, entry] of windows) {
      const opacity = entry.opacityAfterCapture
      delete entry.opacityAfterCapture
      if (opacity !== undefined && !window.isDestroyed()) window.setOpacity(opacity)
    }
  }
  // A replacement takes its own hold in the same turn, so the windows don't flash.
  const onAbort = () => queueMicrotask(release)
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    if (++activeCaptures === 1) {
      for (const [window, entry] of windows) {
        if (!window.isDestroyed()) hideFromCapture(window, entry)
      }
      hiddenSince = performance.now()
    }
    // A native opacity write precedes the compositor displaying the new frame.
    // Overlapping reads share the elapsed wait, including across monitors.
    const remaining = hiddenSince + 2000 / (refreshRate > 0 ? refreshRate : 60) - performance.now()
    if (remaining > 0) await delay(Math.ceil(remaining), undefined, { signal })
    signal.throwIfAborted()
    const result = await read()
    signal.throwIfAborted()
    return result
  } finally {
    signal.removeEventListener('abort', onAbort)
    release()
  }
}

/** Windows can lose capture protection after a soft-hide; reset it when restoring. */
export function applyContentProtection(window: BrowserWindow, forceReset = false): void {
  if (window.isDestroyed()) return
  if (stealthEnabled && forceReset && process.platform === 'win32') {
    window.setContentProtection(false)
  }
  window.setContentProtection(stealthEnabled)
}

function applyWindowPrivacy(window: BrowserWindow, title: string, primary: boolean): void {
  if (window.isDestroyed()) return
  applyContentProtection(window)
  // Chromium's share-window picker omits untitled windows even without content protection.
  window.setTitle(stealthEnabled ? '' : title)
  if (primary) {
    window.setSkipTaskbar(stealthEnabled)
    if (process.platform === 'darwin') window.setHiddenInMissionControl(stealthEnabled)
  }
}

/** Every app window follows the preference, including ones created after a toggle. */
export function registerStealthWindow(window: BrowserWindow, title: string, primary = false): void {
  const entry: ManagedWindow = { title, primary }
  windows.set(window, entry)
  if (activeCaptures > 0) hideFromCapture(window, entry)
  applyWindowPrivacy(window, title, primary)
  window.on('page-title-updated', (event) => {
    event.preventDefault()
    window.setTitle(stealthEnabled ? '' : title)
  })
  window.once('closed', () => windows.delete(window))
}

export function setStealthEnabled(enabled: boolean): void {
  stealthEnabled = enabled
  for (const [window, { title, primary }] of windows) {
    applyWindowPrivacy(window, title, primary)
  }
}
