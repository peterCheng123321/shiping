const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { test } = require('node:test')
const { setImmediate } = require('node:timers/promises')
const load = require('./load-source.cjs')

test('a dense display gets a smaller picker preview, while the snip crops the original frame', async (t) => {
  const displays = [
    { id: 7, size: { width: 1600, height: 900 }, scaleFactor: 2 },
    { id: 8, size: { width: 1920, height: 1080 }, scaleFactor: 1 }
  ]
  const densePreview = Buffer.from('resized dense preview')
  const nativePreview = Buffer.from('native-sized preview')
  const dense = {
    isEmpty: () => false,
    getSize: () => ({ width: 3200, height: 1800 }),
    toJPEG: t.mock.fn(() => Buffer.from('full dense frame')),
    resize: t.mock.fn(() => ({ isEmpty: () => false, toJPEG: () => densePreview }))
  }
  const native = {
    isEmpty: () => false,
    getSize: () => displays[1].size,
    toJPEG: t.mock.fn(() => nativePreview),
    resize: t.mock.fn()
  }
  const frames = [dense, native]
  const windows = []
  const router = new EventEmitter()
  const handles = new Map()
  router.handle = (channel, fn) => handles.set(channel, fn)
  class PickerWindow extends EventEmitter {
    webContents = new EventEmitter()
    destroyed = false
    setAlwaysOnTop = () => undefined
    setVisibleOnAllWorkspaces = () => undefined
    setBounds = () => undefined
    loadFile = () => undefined
    isDestroyed() {
      return this.destroyed
    }
    destroy() {
      this.teardownAt = performance.now()
      this.destroyed = true
      this.emit('closed')
    }
    constructor() {
      super()
      windows.push(this)
    }
  }

  const screenshot = { upload: { data: 'cropped original', mediaType: 'image/png' } }
  const cropScreenshot = t.mock.fn(() => screenshot)
  const { pickScreenshot } = load('src/main/region-picker.ts', {
    electron: {
      BrowserWindow: PickerWindow,
      ipcMain: router,
      screen: { getAllDisplays: () => displays }
    },
    '@electron-toolkit/utils': { is: { dev: false } },
    './window-privacy': { registerStealthWindow: () => {} },
    './take-screenshot': {
      captureScreens: async () => frames,
      findScreenSource: (sources, display) => ({ thumbnail: sources[displays.indexOf(display)] }),
      settingsResolution: (display) => display.size,
      cropScreenshot
    }
  })

  const pending = pickScreenshot()
  await setImmediate()
  const event = { sender: windows[0].webContents }
  const area = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
  const getPickerData = handles.get('getRegionPickerData')
  const preview = getPickerData(event).image
  const otherPreview = getPickerData({ sender: windows[1].webContents }).image
  router.emit('finish-region-picker', event, area)
  const picked = await pending

  assert.deepEqual(
    dense.resize.mock.calls.map((call) => call.arguments),
    [[{ width: 1600, height: 900, quality: 'good' }]]
  )
  assert.equal(dense.toJPEG.mock.callCount(), 0)
  assert.equal(preview, `data:image/jpeg;base64,${densePreview.toString('base64')}`)
  assert.equal(native.resize.mock.callCount(), 0)
  assert.equal(otherPreview, `data:image/jpeg;base64,${nativePreview.toString('base64')}`)
  assert.equal(cropScreenshot.mock.callCount(), 1)
  assert.equal(cropScreenshot.mock.calls[0].arguments[0], dense)
  assert.equal(cropScreenshot.mock.calls[0].arguments[1], displays[0])
  assert.deepEqual(cropScreenshot.mock.calls[0].arguments[2], { displayId: '7', ...area })
  assert.equal(picked.screenshot, screenshot)
  assert.ok(picked.releasedAt <= windows[0].teardownAt)
  assert.ok(windows.every((window) => window.isDestroyed()))
})
