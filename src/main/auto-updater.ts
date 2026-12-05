import { app, ipcMain, net } from 'electron'
import { autoUpdater } from 'electron-updater'
import { INITIAL_UPDATE_STATUS, type AvailableUpdate, type UpdateStatus } from '../shared/update'
import { onSettingsChanged, settings } from './settings'

/**
 * A new release is announced inside the main window only. A native dialog or
 * a system notification is drawn outside content protection, so one popping
 * up mid-interview would show on the shared screen.
 *
 * Windows can download in the background after the user enables it. The
 * current macOS build uses a self-signed certificate and a DMG, so it links
 * to the release. Both platforms offer only stable releases.
 */

const REPO = 'peterCheng123321/shiping'
// The app is often left running for days, on macOS especially
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

let status = INITIAL_UPDATE_STATUS
let checking: Promise<void> | undefined
let initialized = false

function releaseUrl(version: string): string {
  return `https://github.com/${REPO}/releases/tag/v${version}`
}

function setStatus(patch: Partial<UpdateStatus>): void {
  status = { ...status, ...patch }
  const mainWindow = global.mainWindow
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update-status', status)
  }
}

/** Positive when `a` is the later of two dotted versions */
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff) return diff
  }
  return 0
}

/**
 * electron-updater downloads it from the Latest release on every Windows
 * check, and the macOS check does too, so its download count on the release
 * page counts the checks of both. macOS never reads it (it describes the
 * Windows installer), only where its link redirects.
 */
const LATEST_ASSET_URL = `https://github.com/${REPO}/releases/latest/download/latest.yml`
const ASSET_URL = /\/releases\/download\/([^/?#]+)\/[^/?#]+$/
const TAG_URL = /\/releases\/tag\/v(\d+\.\d+\.\d+)$/

/**
 * The Latest release's page (`…/releases/tag/v3.2.2`), from where
 * `releases/latest/download/<asset>` redirects (`…/releases/download/v3.2.2/<asset>`),
 * which skips drafts and pre-releases. GitHub redirects there whether the
 * release has the asset or not. Not the REST API: without a token it allows
 * 60 requests an hour per IP, and a proxy exit shared by many users runs out
 * of them. Electron's `net` goes through the system proxy, which GitHub often
 * needs from China. A renamed repository first redirects to its new
 * `releases/latest/download/<asset>`.
 *
 * The redirects are then followed to the file itself, so the check counts as
 * a download; whether that part fails does not change the result.
 */
function getLatestReleaseUrl(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    // net.fetch would follow the redirects without telling where they led
    const request = net.request({ url: LATEST_ASSET_URL, redirect: 'manual' })
    const timer = setTimeout(() => request.abort(), 15_000)
    let hops = 0
    request.on('redirect', (_status, _method, redirectUrl) => {
      if (redirectUrl.startsWith('https://github.com/') && ASSET_URL.test(redirectUrl)) {
        resolve(redirectUrl.replace(ASSET_URL, '/releases/tag/$1'))
      }
      if (++hops < 5) {
        request.followRedirect()
      } else {
        resolve(null)
        request.abort()
      }
    })
    // The file, a 404 page if the release lacks it, or with no redirect at all
    // an error page (nothing released). Read to the end, then the check is done.
    request.on('response', (response) => {
      resolve(null)
      response.on('data', () => {})
      response.on('end', () => clearTimeout(timer))
      response.on('error', () => clearTimeout(timer))
    })
    request.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    request.on('abort', () => {
      clearTimeout(timer)
      reject(new Error('Timed out'))
    })
    request.end()
  })
}

async function findRelease(): Promise<AvailableUpdate | null> {
  if (process.platform === 'win32') {
    const result = await autoUpdater.checkForUpdates()
    if (!result) throw new Error('请在已安装的 Windows 版本中检查更新。')
    if (!result.isUpdateAvailable) return null
    const { version } = result.updateInfo
    return { version, url: releaseUrl(version), installable: true, phase: 'available' }
  }
  const url = await getLatestReleaseUrl()
  const version = url && TAG_URL.exec(url)?.[1]
  if (!url || !version) throw new Error('无法读取 GitHub 的最新正式版本，请稍后重试。')
  if (compareVersions(version, app.getVersion()) <= 0) return null
  return { version, url, installable: false, phase: 'available' }
}

async function downloadUpdate(): Promise<void> {
  const release = status.release
  if (
    process.platform !== 'win32' ||
    status.check.phase === 'checking' ||
    !release?.installable ||
    (release.phase !== 'available' && release.phase !== 'failed')
  )
    return

  setStatus({ release: { ...release, phase: 'downloading', percent: 0, error: undefined } })
  try {
    await autoUpdater.downloadUpdate()
    setStatus({ release: { ...release, phase: 'downloaded', error: undefined } })
  } catch (error) {
    console.error('Update download failed:', error)
    setStatus({ release: { ...release, phase: 'failed', error: '无法下载更新，请重试。' } })
  }
}

function maybeDownloadUpdate(): void {
  if (settings.autoDownloadUpdates) void downloadUpdate()
}

function checkForUpdate(): Promise<void> {
  if (checking) return checking
  const current = status.release
  if (
    !initialized ||
    current?.phase === 'downloading' ||
    current?.phase === 'downloaded' ||
    current?.phase === 'installing'
  ) {
    return Promise.resolve()
  }
  setStatus({ check: { phase: 'checking' } })
  checking = findRelease()
    .then((release) => {
      // A periodic check for the same version must preserve a failed download for retry.
      const next = release && current?.version === release.version ? current : release
      setStatus({ release: next, check: { phase: 'complete' } })
      maybeDownloadUpdate()
    })
    .catch((error) => {
      console.error('Update check failed:', error)
      setStatus({ check: { phase: 'failed', message: '无法检查更新，请检查网络后重试。' } })
    })
    .finally(() => {
      checking = undefined
    })
  return checking
}

function installationFailed(error: unknown): void {
  console.error('Update install failed:', error)
  const release = status.release
  if (release?.phase === 'installing') {
    setStatus({
      release: { ...release, phase: 'downloaded', error: '无法启动安装，请重试或手动下载。' }
    })
  }
}

export function initAutoUpdater(): void {
  if (initialized || (process.platform !== 'win32' && process.platform !== 'darwin')) return
  if (process.platform === 'win32') {
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false
    autoUpdater.on('download-progress', ({ percent }) => {
      const release = status.release
      const value = Math.max(0, Math.min(100, Math.floor(percent)))
      if (release?.phase === 'downloading' && Number.isFinite(value) && value !== release.percent) {
        setStatus({ release: { ...release, percent: value } })
      }
    })
    autoUpdater.on('error', (error) => {
      if (status.release?.phase === 'installing') installationFailed(error)
    })
    onSettingsChanged((previous) => {
      if (!previous.autoDownloadUpdates) maybeDownloadUpdate()
    })
  }
  initialized = true
  void checkForUpdate()
  setInterval(checkForUpdate, CHECK_INTERVAL_MS).unref()
}

ipcMain.handle('update:get-status', () => status)
ipcMain.handle('update:check', checkForUpdate)
ipcMain.handle('update:download', downloadUpdate)

ipcMain.handle('update:install', () => {
  const release = status.release
  if (process.platform !== 'win32' || !release?.installable || release.phase !== 'downloaded')
    return
  setStatus({ release: { ...release, phase: 'installing', error: undefined } })
  // Let the restart IPC return before the installer closes the app.
  setImmediate(() => {
    try {
      autoUpdater.quitAndInstall(false, true)
    } catch (error) {
      installationFailed(error)
    }
  })
})
