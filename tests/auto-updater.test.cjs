const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { setImmediate: settle } = require('node:timers/promises')
const load = require('./load-source.cjs')

const releaseVersion = '3.8.2'
const releasePage = 'https://github.com/peterCheng123321/shiping/releases/tag/v3.8.2'
const newerRelease = { isUpdateAvailable: true, updateInfo: { version: releaseVersion } }
const noUpdate = { isUpdateAvailable: false, updateInfo: { version: '3.8.1' } }

function fixture(
  t,
  {
    platform = 'win32',
    autoDownloadUpdates = false,
    checkResult = async () => newerRelease,
    downloadResult = async () => {},
    net = {}
  } = {}
) {
  const oldPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { ...oldPlatform, value: platform })
  t.after(() => Object.defineProperty(process, 'platform', oldPlatform))
  const interval = t.mock.method(global, 'setInterval', () => ({ unref: () => undefined }))
  const updater = new EventEmitter()
  updater.checkForUpdates = t.mock.fn(async () => {
    const result = await checkResult()
    updater.emit(
      result.isUpdateAvailable ? 'update-available' : 'update-not-available',
      result.updateInfo
    )
    return result
  })
  updater.downloadUpdate = t.mock.fn(async () => {
    await downloadResult()
    updater.emit('update-downloaded', newerRelease.updateInfo)
    return ['installer.exe']
  })
  updater.quitAndInstall = t.mock.fn()
  const settings = { autoDownloadUpdates }
  let settingsChanged
  const ipc = new Map()
  const { initAutoUpdater } = load('src/main/auto-updater.ts', {
    './settings': {
      settings,
      onSettingsChanged: (listener) => {
        settingsChanged = listener
      }
    },
    electron: {
      app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '3.8.1' }),
      ipcMain: { handle: (name, handler) => ipc.set(name, handler) },
      net
    },
    'electron-updater': { autoUpdater: updater }
  })
  const invoke = (name) => ipc.get('update:' + name)({})
  return {
    updater,
    initAutoUpdater,
    invoke,
    interval,
    status: () => invoke('get-status'),
    enableDownload: () => {
      const previous = { ...settings }
      settings.autoDownloadUpdates = true
      settingsChanged(previous)
    }
  }
}

test('startup and manual checks coalesce, and enabling background download needs no immediate restart', async (t) => {
  const check = Promise.withResolvers()
  const download = Promise.withResolvers()
  const f = fixture(t, { checkResult: () => check.promise, downloadResult: () => download.promise })
  f.initAutoUpdater()
  assert.equal(f.status().check.phase, 'checking')
  const first = f.invoke('check')
  const second = f.invoke('check')
  await settle()
  assert.equal(f.updater.checkForUpdates.mock.callCount(), 1)
  check.resolve(newerRelease)
  await Promise.all([first, second])
  await settle()

  assert.equal(f.status().check.phase, 'complete')
  assert.equal(f.status().release.phase, 'available')
  assert.equal(f.updater.downloadUpdate.mock.callCount(), 0)
  assert.equal(f.interval.mock.callCount(), 1)
  f.enableDownload()
  await settle()
  assert.equal(f.status().release.phase, 'downloading')
  const otherDownload = f.invoke('download')
  f.invoke('install')
  await settle()
  assert.equal(f.updater.downloadUpdate.mock.callCount(), 1)
  assert.equal(f.updater.quitAndInstall.mock.callCount(), 0)
  f.updater.emit('download-progress', { percent: 45 })
  assert.equal(f.status().release.percent, 45)

  download.resolve()
  await otherDownload
  await settle()
  assert.equal(f.status().release.phase, 'downloaded')
  assert.equal(f.updater.quitAndInstall.mock.callCount(), 0)
  assert.equal(f.updater.autoInstallOnAppQuit, true)
  f.invoke('install')
  await settle()
  assert.deepEqual(
    f.updater.quitAndInstall.mock.calls.map(({ arguments: args }) => args),
    [[false, true]]
  )
})

test('an opted-in download starts automatically and a failure can be retried', async (t) => {
  t.mock.method(console, 'error', () => {})
  const failed = Promise.withResolvers()
  let downloads = 0
  const f = fixture(t, {
    autoDownloadUpdates: true,
    downloadResult: async () => {
      downloads++
      if (downloads === 1) await failed.promise
      if (downloads === 2) throw new Error('still offline')
    }
  })
  f.initAutoUpdater()
  await settle()
  assert.equal(f.status().release.phase, 'downloading')
  failed.reject(new Error('network unavailable'))
  await settle()
  assert.equal(f.status().release.phase, 'failed')
  assert.equal(f.status().check.phase, 'complete')
  assert.equal(f.updater.downloadUpdate.mock.callCount(), 1)

  await f.interval.mock.calls[0].arguments[0]()
  await settle()
  assert.equal(f.status().release.phase, 'failed')
  assert.equal(f.updater.downloadUpdate.mock.callCount(), 2)

  await f.invoke('download')
  await settle()
  assert.equal(f.status().release.phase, 'downloaded')
  assert.equal(f.updater.downloadUpdate.mock.callCount(), 3)
  assert.equal(f.updater.quitAndInstall.mock.callCount(), 0)
})

test('a failed check has a status and a successful retry can report no available release', async (t) => {
  t.mock.method(console, 'error', () => {})
  let checks = 0
  const f = fixture(t, {
    checkResult: async () => {
      if (++checks === 1) throw new Error('network unavailable')
      return noUpdate
    }
  })
  f.initAutoUpdater()
  await settle()
  assert.equal(f.status().check.phase, 'failed')
  assert.equal(f.status().release, null)
  await f.invoke('check')
  await settle()
  assert.equal(f.status().check.phase, 'complete')
  assert.equal(f.status().release, null)
  assert.equal(f.updater.checkForUpdates.mock.callCount(), 2)
})

test('macOS reports a newer release without allowing in-app download or install', async (t) => {
  const net = {
    request({ url }) {
      const request = new EventEmitter()
      const target = url.includes('/download/')
        ? 'https://github.com/peterCheng123321/shiping/releases/download/v3.8.2/latest.yml'
        : releasePage
      request.end = () => queueMicrotask(() => request.emit('redirect', 302, 'GET', target))
      request.followRedirect = () =>
        queueMicrotask(() => {
          const response = Object.assign(new EventEmitter(), { statusCode: 200 })
          request.emit('response', response)
          response.emit('end')
        })
      request.abort = () => request.emit('abort')
      return request
    }
  }
  const f = fixture(t, { platform: 'darwin', autoDownloadUpdates: true, net })
  f.initAutoUpdater()
  await settle()
  assert.equal(f.status().check.phase, 'complete')
  assert.deepEqual(f.status().release, {
    version: releaseVersion,
    url: releasePage,
    installable: false,
    phase: 'available'
  })
  await f.invoke('download')
  await f.invoke('install')
  await settle()
  assert.equal(f.updater.checkForUpdates.mock.callCount(), 0)
  assert.equal(f.updater.downloadUpdate.mock.callCount(), 0)
  assert.equal(f.updater.quitAndInstall.mock.callCount(), 0)
})
