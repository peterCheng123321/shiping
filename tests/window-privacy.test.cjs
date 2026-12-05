const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const load = require('./load-source.cjs')

class Window extends EventEmitter {
  destroyed = false
  protection = []
  opacity = 1
  opacityWrites = []
  isDestroyed() {
    return this.destroyed
  }
  isVisible() {
    return !!this.visible
  }
  getOpacity() {
    return this.opacity
  }
  setOpacity(opacity) {
    this.opacityWrites.push(opacity)
    this.opacity = opacity
  }
  setContentProtection(enabled) {
    this.protection.push(enabled)
  }
  setTitle(title) {
    this.title = title
  }
  setSkipTaskbar(skip) {
    this.skipTaskbar = skip
  }
  setHiddenInMissionControl(hidden) {
    this.hiddenInMissionControl = hidden
  }
}

test('a native hide starts transparent on macOS and keeps the opacity for the next show', () => {
  const privacy = load('src/main/window-privacy.ts')
  const bar = new Window()
  bar.visible = true
  bar.opacity = 0.8
  bar.hide = () => {
    assert.equal(bar.opacity, process.platform === 'darwin' ? 0 : 0.8)
    bar.visible = false
  }
  privacy.hideWindowWithoutFade(bar)
  assert.equal(bar.isVisible(), false)
  assert.equal(bar.getOpacity(), 0.8)
})

test('a full capture conceals all app windows across an empty-frame retry and restores before encoding', async () => {
  const display = { id: 7, size: { width: 180, height: 90 }, displayFrequency: 60 }
  const settings = { captureRegion: null, captureScreen: '7' }
  const main = new Window()
  const toolbar = new Window()
  const hidden = new Window()
  const lateMiniBar = new Window()
  toolbar.opacity = 0.8
  hidden.opacity = 0
  let reads = 0
  const image = {
    isEmpty: () => false,
    getSize: () => display.size,
    toPNG() {
      assert.deepEqual(
        [main.opacity, toolbar.opacity, hidden.opacity, lateMiniBar.opacity],
        [1, 0.5, 0, 1]
      )
      return Buffer.from('clean desktop')
    }
  }
  const run = load.createLoader({
    electron: {
      ipcMain: { handle: () => undefined },
      screen: { getAllDisplays: () => [display] },
      desktopCapturer: {
        getSources: async ({ types, thumbnailSize }) => {
          assert.deepEqual(types, ['screen'])
          assert.deepEqual(thumbnailSize, display.size)
          assert.deepEqual([main.opacity, toolbar.opacity, hidden.opacity], [0, 0, 0])
          if (++reads === 1) {
            privacy.setWindowOpacity(toolbar, 0.5)
            privacy.registerStealthWindow(lateMiniBar, 'mini')
            return [{ display_id: '7', thumbnail: { isEmpty: () => true } }]
          }
          assert.equal(lateMiniBar.opacity, 0)
          return [{ display_id: '7', thumbnail: image }]
        }
      }
    },
    './settings': { settings }
  })
  const privacy = run('src/main/window-privacy.ts')
  privacy.setStealthEnabled(false)
  privacy.registerStealthWindow(main, 'app', true)
  privacy.registerStealthWindow(toolbar, 'toolbar')
  privacy.registerStealthWindow(hidden, 'hidden')
  const { takeScreenshot } = run('src/main/take-screenshot.ts')
  const screenshot = await takeScreenshot()
  assert.equal(reads, 2)
  assert.equal(main.protection.at(-1), false)
  assert.equal(screenshot.readPng().toString(), 'clean desktop')
})

test('overlapping captures and cancellation preserve visibility until the last live reader leaves', async () => {
  const privacy = load('src/main/window-privacy.ts')
  const main = new Window()
  const closing = new Window()
  privacy.registerStealthWindow(main, 'app', true)
  privacy.registerStealthWindow(closing, 'toolbar')

  const old = new AbortController()
  const oldEntered = Promise.withResolvers()
  const oldFrame = Promise.withResolvers()
  const obsolete = privacy.withWindowsHiddenForCapture(
    { signal: old.signal, refreshRate: 60 },
    () => {
      oldEntered.resolve()
      return oldFrame.promise
    }
  )
  await oldEntered.promise
  const newer = new AbortController()
  const newEntered = Promise.withResolvers()
  const newFrame = Promise.withResolvers()
  old.abort()
  const current = privacy.withWindowsHiddenForCapture(
    { signal: newer.signal, refreshRate: 60 },
    () => {
      newEntered.resolve()
      return newFrame.promise
    }
  )
  await newEntered.promise
  assert.deepEqual(main.opacityWrites, [0])
  closing.destroyed = true
  closing.emit('closed')
  oldFrame.resolve()
  await assert.rejects(obsolete, { name: 'AbortError' })
  assert.equal(main.opacity, 0)
  newer.abort()
  await Promise.resolve()
  assert.equal(
    main.opacity,
    1,
    'stop restores the window while the native capture is still pending'
  )
  newFrame.resolve()
  await assert.rejects(current, { name: 'AbortError' })
  assert.deepEqual(main.opacityWrites, [0, 1])
  assert.deepEqual(closing.opacityWrites, [0])
})

test('a failed capture keeps a user hide performed during the read', async () => {
  const privacy = load('src/main/window-privacy.ts')
  const main = new Window()
  const toolbar = new Window()
  toolbar.opacity = 0.65
  privacy.registerStealthWindow(main, 'app', true)
  privacy.registerStealthWindow(toolbar, 'toolbar')
  await assert.rejects(
    privacy.withWindowsHiddenForCapture(
      { signal: new AbortController().signal, refreshRate: 0 },
      async () => {
        privacy.setWindowOpacity(main, 0)
        throw new Error('desktop unavailable')
      }
    ),
    /desktop unavailable/
  )
  assert.equal(main.opacity, 0)
  assert.equal(toolbar.opacity, 0.65)
})

test('settings toggle applies to all windows, survives restore, and reaches later pickers', () => {
  const handlers = new Map()
  const mocks = {
    electron: { ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) } },
    './toolbar-window': {},
    './mini-bar-window': {}
  }
  const cache = new Map()
  const privacy = load('src/main/window-privacy.ts', mocks, cache)
  const { settings } = load('src/main/settings.ts', mocks, cache)
  const main = new Window()
  const toolbar = new Window()
  privacy.registerStealthWindow(main, '识屏 Shiping', true)
  privacy.registerStealthWindow(toolbar, '识屏 · 悬浮工具条')
  assert.equal(settings.stealthEnabled, true)
  assert.equal(main.protection.at(-1), true)
  assert.equal(toolbar.protection.at(-1), true)
  assert.equal(main.title, '')

  const update = (enabled) => handlers.get('updateAppSettings')(null, { stealthEnabled: enabled })
  update(false)
  assert.equal(settings.stealthEnabled, false)
  assert.equal(main.protection.at(-1), false)
  assert.equal(toolbar.protection.at(-1), false)
  assert.equal(main.title, '识屏 Shiping')
  assert.equal(main.skipTaskbar, false)
  if (process.platform === 'darwin') assert.equal(main.hiddenInMissionControl, false)

  // The Windows restore path must not turn protection back on after opting out.
  privacy.applyContentProtection(main, true)
  assert.equal(main.protection.at(-1), false)
  const picker = new Window()
  privacy.registerStealthWindow(picker, '识屏 · 框选区域')
  assert.equal(picker.protection.at(-1), false)
  assert.equal(picker.title, '识屏 · 框选区域')
  let prevented = false
  picker.emit('page-title-updated', { preventDefault: () => (prevented = true) })
  assert.equal(prevented, true)
  assert.equal(picker.title, '识屏 · 框选区域')

  picker.destroyed = true
  picker.emit('closed')
  const pickerCalls = picker.protection.length
  update(true)
  assert.equal(main.protection.at(-1), true)
  assert.equal(toolbar.protection.at(-1), true)
  assert.equal(main.title, '')
  assert.equal(toolbar.title, '')
  assert.equal(main.skipTaskbar, true)
  assert.equal(picker.protection.length, pickerCalls)
})

test('mini bar follows stealth changes before creation and after hiding and showing', (t) => {
  const noop = () => {}
  t.mock.method(global, 'setInterval', () => 1)
  t.mock.method(global, 'clearInterval', noop)
  const created = []
  class MiniWindow extends Window {
    constructor() {
      super()
      created.push(this)
    }
    setMenuBarVisibility = noop
    setOpacity = noop
    setAlwaysOnTop = noop
    setVisibleOnAllWorkspaces = noop
    loadFile = noop
    setBounds(bounds) {
      this.bounds = bounds
    }
    getPosition() {
      return [this.bounds?.x ?? 0, this.bounds?.y ?? 0]
    }
    showInactive() {
      this.visible = true
    }
    isVisible() {
      return this.visible
    }
    hide() {
      this.visible = false
    }
    moveTop = noop
  }
  const mocks = {
    electron: {
      BrowserWindow: MiniWindow,
      ipcMain: { handle: noop },
      screen: {
        getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })
      }
    },
    '@electron-toolkit/utils': { is: { dev: false } }
  }
  const cache = new Map()
  const privacy = load('src/main/window-privacy.ts', mocks, cache)
  const bar = load('src/main/mini-bar-window.ts', mocks, cache)
  privacy.setStealthEnabled(false)
  bar.attachMiniBar(new Window())
  // A renderer of its own: not created until the bar is first shown
  assert.equal(created.length, 0)
  bar.showMiniBar([100, 100])
  const mini = created.at(-1)
  assert.equal(mini.protection.at(-1), false)
  assert.equal(mini.title, '识屏 · 极简悬浮条')
  // Counted as shown at once, so its keys are held; on screen once painted
  assert.equal(bar.isMiniBarVisible(), true)
  assert.equal(!!mini.isVisible(), false)
  mini.emit('ready-to-show')
  assert.equal(mini.isVisible(), true)
  assert.equal(mini.protection.at(-1), false)
  privacy.setStealthEnabled(true)
  assert.equal(mini.protection.at(-1), true)
  assert.equal(mini.title, '')
  bar.hideMiniBar()
  privacy.setStealthEnabled(false)
  bar.showMiniBar()
  assert.equal(created.length, 1)
  assert.equal(mini.isVisible(), true)
  assert.equal(mini.protection.at(-1), false)
  assert.equal(mini.title, '识屏 · 极简悬浮条')
  bar.hideMiniBar()
  assert.equal(bar.isMiniBarVisible(), false)
})

test('a mini bar hidden before its page painted stays hidden', (t) => {
  const noop = () => {}
  t.mock.method(global, 'setInterval', () => 1)
  t.mock.method(global, 'clearInterval', noop)
  const created = []
  class MiniWindow extends Window {
    constructor() {
      super()
      created.push(this)
    }
    setMenuBarVisibility = noop
    setOpacity = noop
    setAlwaysOnTop = noop
    setVisibleOnAllWorkspaces = noop
    loadFile = noop
    setBounds = noop
    getPosition = () => [0, 0]
    showInactive() {
      this.visible = true
    }
    hide() {
      this.visible = false
    }
    moveTop = noop
  }
  const mocks = {
    electron: {
      BrowserWindow: MiniWindow,
      ipcMain: { handle: noop },
      screen: {
        getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })
      }
    },
    '@electron-toolkit/utils': { is: { dev: false } }
  }
  const cache = new Map()
  load('src/main/window-privacy.ts', mocks, cache)
  const bar = load('src/main/mini-bar-window.ts', mocks, cache)
  bar.attachMiniBar(new Window())
  bar.showMiniBar([100, 100])
  bar.hideMiniBar()
  const mini = created.at(-1)
  mini.emit('ready-to-show')
  assert.equal(!!mini.visible, false)
  assert.equal(bar.isMiniBarVisible(), false)
})

test('showMiniBar with afterAppHide waits for app.isHidden() and cancels if hidden meanwhile', (t) => {
  const noop = () => {}
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(global, 'setInterval', () => 1)
  t.mock.method(global, 'clearInterval', noop)
  const created = []
  let appHidden = false
  class MiniWindow extends Window {
    constructor() {
      super()
      created.push(this)
    }
    setMenuBarVisibility = noop
    setOpacity = noop
    setAlwaysOnTop = noop
    setVisibleOnAllWorkspaces = noop
    loadFile = noop
    setBounds = noop
    getPosition = () => [0, 0]
    showInactive() {
      this.visible = true
    }
    isVisible() {
      return !!this.visible
    }
    hide() {
      this.visible = false
    }
    moveTop = noop
  }
  const mocks = {
    electron: {
      app: { isHidden: () => appHidden },
      BrowserWindow: MiniWindow,
      ipcMain: { handle: noop },
      screen: {
        getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })
      }
    },
    '@electron-toolkit/utils': { is: { dev: false } }
  }
  const cache = new Map()
  load('src/main/window-privacy.ts', mocks, cache)
  const bar = load('src/main/mini-bar-window.ts', mocks, cache)
  bar.attachMiniBar(new Window())

  // First creation: ready-to-show while still waiting for app.hide() must not present yet
  bar.showMiniBar([100, 100], { afterAppHide: true })
  const mini = created.at(-1)
  mini.emit('ready-to-show')
  assert.equal(mini.isVisible(), false)
  assert.equal(bar.isMiniBarVisible(), true)

  // Still not hidden after 10ms
  t.mock.timers.tick(10)
  assert.equal(mini.isVisible(), false)

  // Once macOS finishes app.hide(), the next poll presents the bar
  appHidden = true
  t.mock.timers.tick(10)
  assert.equal(mini.isVisible(), true)

  // Re-entering with bar already ready: hiding before app.hide() settles keeps it hidden
  bar.hideMiniBar()
  appHidden = false
  bar.showMiniBar([100, 100], { afterAppHide: true })
  assert.equal(mini.isVisible(), false)
  bar.hideMiniBar()
  appHidden = true
  t.mock.timers.tick(20)
  assert.equal(mini.isVisible(), false)
})

test('existing installations default to stealth on and a saved opt-out survives restart', () => {
  const saved = new Map([
    ['interview-coder-settings', JSON.stringify({ version: 8, state: { hideDockIcon: true } })]
  ])
  global.localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: (key) => saved.delete(key)
  }
  const prompts = Object.fromEntries(
    fs
      .readdirSync(path.join(__dirname, '../src/renderer/src/lib/store/prompts'))
      .map((name) => [`./prompts/${name}?raw`, 'fixture prompt'])
  )
  try {
    const { useSettingsStore: store } = load('src/renderer/src/lib/store/settings.ts', prompts)
    assert.equal(store.getState().stealthEnabled, true)
    store.getState().updateSetting('stealthEnabled', false)
    const { useSettingsStore: restarted } = load('src/renderer/src/lib/store/settings.ts', prompts)
    assert.equal(restarted.getState().stealthEnabled, false)
    assert.equal(restarted.getState().hideDockIcon, true)
  } finally {
    delete global.localStorage
  }
})
