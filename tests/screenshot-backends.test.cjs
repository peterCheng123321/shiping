const assert = require('node:assert/strict')
const { test } = require('node:test')
const load = require('./load-source.cjs')

const display = { id: 7, size: { width: 180, height: 90 }, displayFrequency: 60 }
const otherDisplay = { ...display, id: 8 }
const area = { displayId: display.id.toString(), x: 0.25, y: 0, width: 0.5, height: 0.5 }

function image(t, content, size = display.size) {
  return {
    isEmpty: () => false,
    getSize: () => size,
    toPNG: t.mock.fn(() => Buffer.from(content))
  }
}

function fixture(
  t,
  {
    displays = [display],
    captureRegion = null,
    native = async () => undefined,
    sources = async () => []
  } = {}
) {
  const tryCaptureScreen = t.mock.fn(native)
  const getSources = t.mock.fn(sources)
  const withWindowsHiddenForCapture = t.mock.fn(async (_options, capture) => capture())
  const screenshot = load('src/main/take-screenshot.ts', {
    electron: {
      desktopCapturer: { getSources },
      ipcMain: { handle: () => undefined },
      screen: {
        getAllDisplays: () => displays,
        getCursorScreenPoint: () => ({ x: 1, y: 1 }),
        getDisplayNearestPoint: () => display
      }
    },
    './screen-capture-kit': { tryCaptureScreen },
    './settings': { settings: { captureRegion, captureScreen: String(display.id) } },
    './window-privacy': { withWindowsHiddenForCapture }
  })

  return { ...screenshot, tryCaptureScreen, getSources, withWindowsHiddenForCapture }
}

test('the ScreenCaptureKit frame reaches the existing crop and encoder without hiding app windows', async (t) => {
  const full = image(t, 'native full frame')
  const cropped = image(t, 'native crop', { width: 90, height: 45 })
  full.crop = t.mock.fn(() => cropped)
  const { takeScreenshot, tryCaptureScreen, getSources, withWindowsHiddenForCapture } = fixture(t, {
    captureRegion: area,
    native: async () => full
  })
  const { signal } = new AbortController()

  const screenshot = await takeScreenshot(signal)
  assert.deepEqual(tryCaptureScreen.mock.calls[0].arguments, [display, signal])
  assert.deepEqual(full.crop.mock.calls[0].arguments, [{ x: 45, y: 0, width: 90, height: 45 }])
  assert.equal(full.toPNG.mock.callCount(), 0)
  assert.equal(screenshot.readPng().toString(), 'native crop')
  assert.equal(getSources.mock.callCount(), 0)
  assert.equal(withWindowsHiddenForCapture.mock.callCount(), 0)
})

test('an unavailable native frame uses the window-hidden Electron path for the same display', async (t) => {
  const full = image(t, 'legacy frame')
  const { takeScreenshot, getSources, withWindowsHiddenForCapture } = fixture(t, {
    sources: async () => [{ display_id: String(display.id), thumbnail: full }]
  })
  const { signal } = new AbortController()

  const screenshot = await takeScreenshot(signal)
  assert.deepEqual(withWindowsHiddenForCapture.mock.calls[0].arguments[0], {
    signal,
    refreshRate: display.displayFrequency
  })
  assert.equal(getSources.mock.callCount(), 1)
  assert.equal(screenshot.readPng().toString(), 'legacy frame')
})

test('a canceled native attempt does not start obscuring the desktop for a fallback', async (t) => {
  const controller = new AbortController()
  const { takeScreenshot, getSources, withWindowsHiddenForCapture } = fixture(t, {
    native: async () => {
      controller.abort()
      return undefined
    }
  })

  await assert.rejects(takeScreenshot(controller.signal), { name: 'AbortError' })
  assert.equal(getSources.mock.callCount(), 0)
  assert.equal(withWindowsHiddenForCapture.mock.callCount(), 0)
})

test('the Electron fallback retries a missing target without capturing another monitor', async (t) => {
  const wrong = image(t, 'another monitor')
  const { takeScreenshot, getSources, EMPTY_SCREEN_MESSAGE } = fixture(t, {
    displays: [display, otherDisplay],
    sources: async () => [{ display_id: String(otherDisplay.id), thumbnail: wrong }]
  })

  await assert.rejects(takeScreenshot(), { message: EMPTY_SCREEN_MESSAGE })
  assert.equal(getSources.mock.callCount(), 2)
  assert.equal(wrong.toPNG.mock.callCount(), 0)
})

test('the Electron fallback still accepts an unlabelled source when only one monitor is connected', async (t) => {
  const full = image(t, 'unlabelled desktop frame')
  const { takeScreenshot } = fixture(t, {
    sources: async () => [{ display_id: '', thumbnail: full }]
  })

  assert.equal((await takeScreenshot()).readPng().toString(), 'unlabelled desktop frame')
})

test('a disconnected target does not use the remaining monitor as an unlabelled fallback', async (t) => {
  const displays = [display, otherDisplay]
  const full = image(t, 'remaining monitor frame')
  const { takeScreenshot, EMPTY_SCREEN_MESSAGE } = fixture(t, {
    displays,
    sources: async () => {
      if (displays[0] === display) displays.shift()
      return [{ display_id: '', thumbnail: full }]
    }
  })

  await assert.rejects(takeScreenshot(), { message: EMPTY_SCREEN_MESSAGE })
  assert.equal(full.toPNG.mock.callCount(), 0)
})
