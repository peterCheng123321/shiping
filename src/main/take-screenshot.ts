import {
  desktopCapturer,
  ipcMain,
  screen,
  shell,
  systemPreferences,
  type DesktopCapturerSource,
  type Display,
  type NativeImage
} from 'electron'
import { regionToPixels, type RegionRect } from '../shared/capture-region'
import { settings } from './settings'
import { withWindowsHiddenForCapture } from './window-privacy'
import { tryCaptureScreen } from './screen-capture-kit'

/** A connected screen, as offered by the capture-screen picker in settings */
export interface DisplayOption {
  /** `Display.id` as a string, the value stored in `settings.captureScreen` */
  id: string
  /** Name the OS gives the monitor, e.g. `DELL U2720Q`; may be blank */
  label: string
  primary: boolean
  /** The resolution the OS display settings show, so the user can tell screens apart */
  width: number
  height: number
}

/**
 * Windows settings show physical pixels, macOS the "looks like" size, which is
 * the DIP size: a 4K panel at 2x is listed as 2560×1440, not 5120×2880.
 */
export function settingsResolution(display: Display): Electron.Size {
  const scale = process.platform === 'darwin' ? 1 : display.scaleFactor
  return {
    width: Math.round(display.size.width * scale),
    height: Math.round(display.size.height * scale)
  }
}

/**
 * The capture source of a screen. Sources come in no particular order, so
 * `sources[0]` is not the primary screen; `display_id` matches `Display.id`
 * on macOS and Windows.
 */
export function findScreenSource(
  sources: DesktopCapturerSource[],
  display: Display
): DesktopCapturerSource | undefined {
  return sources.find((s) => s.display_id === String(display.id))
}

/**
 * Capture every screen, `displays` being the ones the caller needs. The first
 * capture after launch now and then comes back empty for one screen (seen on
 * macOS with an external one) while the next is fine, so a needed screen that
 * comes back empty is captured once more.
 */
export async function captureScreens(
  thumbnailSize: Electron.Size,
  displays: Display[],
  signal?: AbortSignal
): Promise<DesktopCapturerSource[]> {
  const capture = (): Promise<DesktopCapturerSource[]> => {
    signal?.throwIfAborted()
    return desktopCapturer.getSources({ types: ['screen'], thumbnailSize, fetchWindowIcons: false })
  }
  const sources = await capture()
  const needsRetry = displays.some((d) => {
    const source = findScreenSource(sources, d)
    return !source || source.thumbnail.isEmpty()
  })
  return needsRetry ? capture() : sources
}

/**
 * What to capture. A region pins the capture to its own screen; otherwise it
 * is the screen fixed in settings, or the one under the cursor. A chosen
 * screen that is no longer connected is passed over, keeping the choice for
 * when it is plugged back in.
 */
function getCaptureTarget(): { display: Display; region: RegionRect | null } {
  const displays = screen.getAllDisplays()
  const byId = (id: string): Display | undefined => displays.find((d) => String(d.id) === id)

  const region = settings.captureRegion
  const regionDisplay = region && byId(region.displayId)
  if (regionDisplay) return { display: regionDisplay, region }

  const display =
    byId(settings.captureScreen) ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  return { display, region: null }
}

export interface CapturedScreenshot {
  /** Encoded once, then reused verbatim for this image in every request. */
  upload: { mediaType: 'image/png' | 'image/jpeg'; data: string }
  /** Original resolution and lossless pixels for the optional local save. */
  readPng: () => Buffer
  /** Base64 PNG sized for the gallery's 160 CSS pixel tiles on a 2x display. */
  thumbnail: string
}

export const EMPTY_SCREEN_MESSAGE = '未取得屏幕图像，请确认显示器已连接后重试。'

const JPEG_QUALITY = 90

/** Sample full-resolution strips so tiny glyphs and flat charts are represented
 * at their actual scale. Only switch when the expected transfer saving is substantial. */
function preferJpeg(image: NativeImage, width: number, height: number): boolean {
  if (width * height < 400_000 || height < 96) return false
  const stripHeight = 16
  const positions = [0.2, 0.5, 0.8]
  let pngBytes = 0
  let jpegBytes = 0
  for (const position of positions) {
    const strip = image.crop({
      x: 0,
      y: Math.floor((height - stripHeight) * position),
      width,
      height: stripHeight
    })
    pngBytes += strip.toPNG().length
    jpegBytes += strip.toJPEG(JPEG_QUALITY).length
  }
  const estimatedPngBytes = (pngBytes * height) / (stripHeight * positions.length)
  return estimatedPngBytes >= 256 * 1024 && jpegBytes > 0 && jpegBytes < 0.65 * pngBytes
}

function encodeScreenshot(image: NativeImage): CapturedScreenshot {
  const { width, height } = image.getSize()
  let png: Buffer | undefined
  const readPng = () => (png ??= image.toPNG())
  const jpeg = preferJpeg(image, width, height) ? image.toJPEG(JPEG_QUALITY) : undefined
  const upload: CapturedScreenshot['upload'] = jpeg?.length
    ? { mediaType: 'image/jpeg', data: jpeg.toString('base64') }
    : { mediaType: 'image/png', data: readPng().toString('base64') }
  const scale = Math.min(1, 320 / Math.max(width, height))
  if (scale === 1) return { readPng, upload, thumbnail: upload.data }
  const preview = image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  })
  const thumbnail = preview.isEmpty()
    ? readPng().toString('base64')
    : preview.toPNG().toString('base64')
  return { readPng, upload, thumbnail }
}

export async function takeScreenshot(
  signal = new AbortController().signal
): Promise<CapturedScreenshot> {
  const { display, region } = getCaptureTarget()
  const native = await tryCaptureScreen(display, signal)
  signal.throwIfAborted()
  const image = native ?? (await captureWithElectron(display, signal))
  signal.throwIfAborted()
  return encodeScreenshot(region ? image.crop(regionToPixels(region, image.getSize())) : image)
}

async function captureWithElectron(display: Display, signal: AbortSignal): Promise<NativeImage> {
  const { width, height } = display.size
  const sources = await withWindowsHiddenForCapture(
    { signal, refreshRate: display.displayFrequency },
    () => captureScreens({ width, height }, [display], signal)
  )
  // A driver can omit display_id. Use that source only when there is exactly
  // one screen and one source, so a disconnected monitor never captures another.
  const currentDisplays = screen.getAllDisplays()
  const onlySource =
    sources.length === 1 && currentDisplays.length === 1 && currentDisplays[0].id === display.id
      ? sources[0]
      : undefined
  const source =
    findScreenSource(sources, display) ?? (onlySource?.display_id ? undefined : onlySource)
  if (!source || source.thumbnail.isEmpty()) throw new Error(EMPTY_SCREEN_MESSAGE)
  return source.thumbnail
}

/** Only offer the system settings link when the failure actually indicates a permissions issue. */
export function describeScreenCaptureError(error: unknown) {
  if (process.platform === 'darwin') {
    const status = systemPreferences.getMediaAccessStatus('screen')
    if (
      status === 'denied' ||
      status === 'restricted' ||
      (error instanceof Error &&
        (error.name === 'NotAllowedError' ||
          /permission denied|not permitted|not authorized/i.test(error.message)))
    ) {
      return {
        permissionSettings: true,
        message:
          '请在「系统设置 → 隐私与安全 → 录屏与系统录音」中允许识屏。若系统提示重新打开应用，请重开后再截图。'
      }
    }
  }
  const detail = error instanceof Error ? error.message : ''
  const message =
    !detail || detail === EMPTY_SCREEN_MESSAGE
      ? EMPTY_SCREEN_MESSAGE
      : `无法读取屏幕图像（${detail}），请重试。`
  return { permissionSettings: false, message }
}

ipcMain.handle('openScreenRecordingSettings', async () => {
  if (process.platform !== 'darwin') return false
  try {
    await shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
    )
    return true
  } catch {
    return false
  }
})

/**
 * An area of a capture of `display`, taken at whatever resolution, as the
 * screenshot takeScreenshot() would make of it: sized in DIPs, not physical
 * pixels, so it costs the model what the same area of a full capture would.
 */
export function cropScreenshot(
  capture: NativeImage,
  display: Display,
  area: RegionRect
): CapturedScreenshot {
  const { width, height } = regionToPixels(area, display.size)
  const cropped = capture.crop(regionToPixels(area, capture.getSize()))
  const size = cropped.getSize()
  if (size.width === width && size.height === height) return encodeScreenshot(cropped)
  return encodeScreenshot(cropped.resize({ width, height, quality: 'best' }))
}

/** Connected screens, numbered left to right so the list matches the desk */
function listDisplays(): DisplayOption[] {
  const primaryId = screen.getPrimaryDisplay().id
  return screen
    .getAllDisplays()
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
    .map((d) => ({
      id: String(d.id),
      label: d.label,
      primary: d.id === primaryId,
      ...settingsResolution(d)
    }))
}

ipcMain.handle('getDisplays', () => listDisplays())
