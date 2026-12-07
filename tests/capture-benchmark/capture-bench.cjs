'use strict'

const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { EventEmitter } = require('node:events')
const { existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { mkdtemp } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { createInterface } = require('node:readline')
const { setTimeout: sleep } = require('node:timers/promises')
const electron = process.versions.electron ? require('electron') : {}

const { app, BrowserWindow, desktopCapturer, nativeImage, screen, systemPreferences } = electron
const minDisplay = { width: 750, height: 550 }
const captureFiles = [
  'src/main/take-screenshot.ts',
  'src/main/screen-capture-kit.ts',
  'src/shared/capture-region.ts',
  'native/screen-capture-kit.mm',
  'tests/load-source.cjs',
  'build/compiled/screen-capture-kit.node'
]
const metadataName = 'capture-bench-revision.json'
// Electron and CoreGraphics may read the same display in different color
// spaces. The saturated marker colors stay >200 RGB units from the backdrop.
const markerDistanceSquared = 110 * 110

function hashInputs(repo) {
  return Object.fromEntries(captureFiles.filter((name) => existsSync(join(repo, name)))
    .map((name) => [name, createHash('sha256').update(readFileSync(join(repo, name))).digest('hex')]))
}

function validateRevision(revision) {
  assert.match(revision, /^[0-9a-f]{12,40}$/)
}

function identifyTree(repo) {
  const sha256 = hashInputs(repo)
  const metadataFile = join(repo, metadataName)
  if (existsSync(metadataFile)) {
    const metadata = JSON.parse(readFileSync(metadataFile, 'utf8'))
    validateRevision(metadata.revision)
    assert.equal(typeof metadata.captureSourceHasUncommittedChanges, 'boolean')
    assert.deepEqual(sha256, metadata.sha256, 'staged benchmark inputs differ from their SHA-256 manifest')
    return metadata
  }
  const revision = execFileSync('git', ['-C', repo, 'rev-parse', '--short=12', 'HEAD'], {
    encoding: 'utf8'
  }).trim()
  const changes = execFileSync('git', ['-C', repo, 'status', '--porcelain', '--', ...captureFiles], {
    encoding: 'utf8'
  }).trim()
  return { revision, captureSourceHasUncommittedChanges: Boolean(changes), sha256 }
}

function captureSource(repo, native) {
  const load = require(join(repo, 'tests', 'load-source.cjs'))
  const display = screen.getPrimaryDisplay()
  const settings = { captureScreen: String(display.id), captureRegion: null }
  let electronFrames = 0
  const invalidation = new EventEmitter()
  const fakeScreen = {
    on: invalidation.on.bind(invalidation),
    getAllDisplays: screen.getAllDisplays.bind(screen),
    getDisplayNearestPoint: screen.getDisplayNearestPoint.bind(screen),
    getCursorScreenPoint: screen.getCursorScreenPoint.bind(screen),
    getPrimaryDisplay: screen.getPrimaryDisplay.bind(screen)
  }
  const loadCapture = load.createLoader({
    electron: {
      app: { isPackaged: false, getAppPath: () => repo },
      BrowserWindow,
      desktopCapturer: {
        getSources(options) {
          electronFrames++
          return desktopCapturer.getSources(options)
        }
      },
      screen: fakeScreen,
      nativeImage,
      systemPreferences,
      ipcMain: { handle() {} }
    },
    './settings': { settings }
  })
  const { takeScreenshot } = loadCapture('src/main/take-screenshot.ts')
  return {
    resetFilter() {
      // Runs the bridge's production display-invalidation handler before timing.
      invalidation.emit('display-metrics-changed')
    },
    async capture() {
      const before = electronFrames
      const started = performance.now()
      const base64 = await takeScreenshot()
      const elapsedMs = performance.now() - started
      assert(typeof base64 === 'string' && base64.length, 'capture produced no PNG')
      const attempts = electronFrames - before
      assert(native || attempts > 0, 'upstream baseline did not call Electron desktopCapturer')
      return {
        base64,
        sample: {
          ms: Math.round(elapsedMs * 100) / 100,
          route: attempts ? 'Electron' : 'ScreenCaptureKit',
          electronCalls: attempts
        }
      }
    }
  }
}

function stats(samples) {
  const sorted = samples.map((item) => item.ms).sort((a, b) => a - b)
  const half = Math.floor(sorted.length / 2)
  const p50 = sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
  const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1]
  return {
    n: sorted.length,
    medianMs: Number(p50.toFixed(2)),
    p95Ms: p95,
    nativeFrames: samples.filter(({ route }) => route === 'ScreenCaptureKit').length,
    samples
  }
}

const markers = [
  { name: 'main', rgb: [255, 23, 96], hex: '#ff1760', y: 125, width: 470, height: 270, level: 1 },
  { name: 'toolbar', rgb: [255, 234, 0], hex: '#ffea00', y: 78, width: 265, height: 38, level: 2 },
  { name: 'miniBar', rgb: [237, 24, 255], hex: '#ed18ff', y: 415, width: 186, height: 42, level: 2 }
]

async function createMarker(display, marker) {
  const window = new BrowserWindow({
    x: display.bounds.x + 90,
    y: display.bounds.y + marker.y,
    width: marker.width,
    height: marker.height,
    type: 'panel',
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    focusable: marker.name === 'main',
    skipTaskbar: true,
    webPreferences: { backgroundThrottling: false, sandbox: true }
  })
  window.setAlwaysOnTop(true, 'screen-saver', marker.level)
  window.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true
  })
  await window.loadURL('data:text/html,' + encodeURIComponent(
    '<!doctype html><body style="margin:0"><div style="position:fixed;inset:0;background:' + marker.hex + '"></div></body>'
  ))
  return [marker.name, { window, marker }]
}

function markerFractions(base64, windows, display) {
  const image = nativeImage.createFromBuffer(Buffer.from(base64, 'base64'))
  assert(!image.isEmpty())
  const { width, height } = image.getSize()
  const sx = width / display.size.width
  const sy = height / display.size.height
  const result = {}
  for (const [name, { window, marker }] of windows) {
    const bounds = window.getBounds()
    const crop = image.crop({
      x: Math.round((bounds.x - display.bounds.x + 8) * sx),
      y: Math.round((bounds.y - display.bounds.y + 8) * sy),
      width: Math.round((bounds.width - 16) * sx),
      height: Math.round((bounds.height - 16) * sy)
    }).toBitmap()
    assert(crop.length > 0)
    let matching = 0
    for (let index = 0; index < crop.length; index += 4) {
      const red = crop[index + 2] - marker.rgb[0]
      const green = crop[index + 1] - marker.rgb[1]
      const blue = crop[index] - marker.rgb[2]
      if (red * red + green * green + blue * blue <= markerDistanceSquared) matching++
    }
    result[name] = {
      matching,
      total: crop.length / 4,
      fraction: matching * 4 / crop.length,
      geometry: bounds,
      windowVisible: window.isVisible(),
      windowOpacity: window.getOpacity(),
      centerRgb: [2, 1, 0].map((offset) => crop[Math.floor(crop.length / 8) * 4 + offset])
    }
  }
  return { dimensions: { width, height }, regions: result }
}

async function runCaptureBench({ baseline, patch, backdrop = join(__dirname, 'backdrop'), samples = 12, coldSamples = 5 }) {
  assert.equal(process.platform, 'darwin')
  assert(Number.isInteger(samples) && samples >= 3 && samples <= 30)
  assert(Number.isInteger(coldSamples) && coldSamples >= 1 && coldSamples <= 10)
  const permission = systemPreferences.getMediaAccessStatus('screen')
  assert.equal(permission, 'granted', 'Grant Screen & System Audio Recording permission to the current Electron test app, then relaunch.')
  const display = screen.getPrimaryDisplay()
  assert(display.size.width >= minDisplay.width && display.size.height >= minDisplay.height,
    'Set the primary display to at least 750 × 550 logical pixels.')

  const base = captureSource(baseline, false)
  const pr = captureSource(patch, true)
  const before = global.mainWindow
  const previouslyVisible = BrowserWindow.getAllWindows().filter((window) => window.isVisible())
  const fixture = spawn(backdrop, [], { stdio: ['pipe', 'pipe', 'ignore'] })
  const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]()
  const nextLine = (expected) => Promise.race([
    lines.next().then(({ value }) => {
      assert.equal(value, expected, 'could not raise the synthetic desktop')
    }),
    sleep(3000, undefined, { ref: false }).then(() => {
      throw new Error('synthetic desktop fixture did not respond')
    })
  ])
  let windows = []

  async function back() {
    fixture.stdin.write('back\n')
    await nextLine('back')
    await sleep(160)
  }

  async function layout(names, protection = true) {
    for (const [name, { window }] of windows) {
      if (!names.includes(name)) {
        window.hide()
        continue
      }
      window.setContentProtection(protection)
      window.showInactive()
    }
    await sleep(160)
  }

  async function measurePair(count, cold = false) {
    const baseSamples = []
    const prSamples = []
    for (let n = 0; n < count; n++) {
      if (cold) pr.resetFilter()
      const order = n % 2 ? [[pr, prSamples], [base, baseSamples]] : [[base, baseSamples], [pr, prSamples]]
      for (const [backend, destination] of order) {
        const { sample } = await backend.capture()
        destination.push(sample)
      }
    }
    return { baseline: stats(baseSamples), patch: stats(prSamples) }
  }

  async function pixels(backend, activeWindows) {
    const captured = await backend.capture()
    const visibility = markerFractions(captured.base64, windows.filter(([name]) => activeWindows.includes(name)), display)
    return { ...captured.sample, ...visibility }
  }

  try {
    await nextLine('front')
    for (const window of previouslyVisible) window.hide()
    windows = await Promise.all(markers.map((marker) => createMarker(display, marker)))
    global.mainWindow = windows[0][1].window
    await back()
    const result = {
      configurations: {
        os: process.getSystemVersion(),
        osBuild: execFileSync('/usr/bin/sw_vers', ['-buildVersion'], { encoding: 'utf8' }).trim(),
        arch: process.arch,
        electron: process.versions.electron,
        display: {
          width: display.size.width,
          height: display.size.height,
          scaleFactor: display.scaleFactor,
          frequency: display.displayFrequency,
          displayCount: screen.getAllDisplays().length
        },
        baseline: identifyTree(baseline),
        patch: identifyTree(patch)
      },
      method: {
        scope: 'production takeScreenshot from TypeScript entry through PNG and base64 ready',
        warmOrder: 'alternating, no concurrent captures',
        cold: 'production display-invalidation handler invoked before each measurement',
        positiveControl: 'baseline Electron path with capture protection disabled on marker panels',
        pixelMatch: 'RGB Euclidean distance <=110 from saturated marker on blue backdrop'
      },
      panels: {},
      timings: {}
    }

    async function panelTest(key, names, positive) {
      if (!positive) {
        await layout(names, false)
        positive = await pixels(base, names)
      }
      await layout(names, true)
      const protectedCapture = await pixels(base, names)
      const filtered = await pixels(pr, names)
      result.panels[key] = {
        positive,
        protectedCapture,
        filtered,
        positiveControlVisible: Object.values(positive.regions).every(({ fraction }) => fraction > 0.8)
      }
    }

    // Start with all windows hidden. This is a fresh production bridge cache.
    await layout([])
    app.hide()
    await sleep(160)
    result.applicationHidden = app.isHidden()
    result.timings.coldAllWindowsHidden = await measurePair(coldSamples, true)
    app.show()
    await sleep(240)
    assert(!app.isHidden(), 'test app stayed hidden after it was shown')
    const fullOverlay = ['main', 'toolbar']
    await layout(fullOverlay, false)
    await sleep(260)
    // Leave the hidden filter intact and show unprotected panels to verify that
    // reusing it safely excludes windows that opened after it was prepared.
    result.visibleAfterHidden = await pixels(pr, fullOverlay)
    // A protected-to-unprotected toggle may keep the OS sharing flag latched, so
    // take the positive sample before enabling protection for the first time.
    const visibleUnprotected = await pixels(base, fullOverlay)
    await panelTest('mainAndToolbar', fullOverlay, visibleUnprotected)
    result.timings.coldMainAndToolbar = await measurePair(coldSamples, true)
    await measurePair(3)
    result.timings.warmMainAndToolbar = await measurePair(samples)
    await panelTest('miniBarOnly', ['miniBar'])
    result.timings.coldMiniOnly = await measurePair(coldSamples, true)
    return result
  } finally {
    app.show()
    global.mainWindow = before
    for (const [, { window }] of windows) if (!window.isDestroyed()) window.destroy()
    for (const window of previouslyVisible) if (!window.isDestroyed()) window.showInactive()
    fixture.stdin.end('exit\n')
    if (fixture.exitCode === null && fixture.signalCode === null) fixture.kill()
  }
}

async function main() {
  const [, , baseDir, patchDir, mode] = process.argv
  if (!baseDir || !patchDir || (mode && !['--request', '--preflight'].includes(mode))) {
    console.error('Usage: electron capture-bench.cjs <upstream checkout> <PR checkout> [--preflight | --request]')
    app.exit(2)
    return
  }
  const profile = await mkdtemp(join(tmpdir(), 'shiping-bench-profile-'))
  app.setPath('userData', profile)
  app.on('window-all-closed', () => {})
  try {
    await app.whenReady()
    if (mode === '--preflight') {
      const display = screen.getPrimaryDisplay()
      console.log(JSON.stringify({
        os: process.getSystemVersion(),
        electron: process.versions.electron,
        screen: systemPreferences.getMediaAccessStatus('screen'),
        display: { ...display.size, scaleFactor: display.scaleFactor }
      }))
    } else if (mode === '--request') {
      console.error('Grant the Electron test app Screen & System Audio Recording if macOS asks.')
      // Requests permission through the normal system UI. The returned thumbnail is discarded.
      await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
      console.log(JSON.stringify({ screen: systemPreferences.getMediaAccessStatus('screen') }))
    } else {
      const result = await runCaptureBench({ baseline: resolve(baseDir), patch: resolve(patchDir) })
      console.log(JSON.stringify(result, null, 2))
    }
  } finally {
    app.on('quit', () => { rmSync(profile, { recursive: true, force: true }) })
    app.quit()
  }
}

module.exports = runCaptureBench
if (app && process.argv[1] && resolve(process.argv[1]) === __filename) {
  main().catch((error) => {
    console.error(error.stack)
    app.exit(1)
  })
} else if (!app && require.main === module) {
  const [command, repo, revision, status] = process.argv.slice(2)
  assert(command === '--stamp' && repo && (!status || status === '--dirty'),
    'Usage: node capture-bench.cjs --stamp <checkout> <revision> [--dirty]')
  validateRevision(revision)
  const sha256 = hashInputs(repo)
  const metadata = { revision, captureSourceHasUncommittedChanges: status === '--dirty', sha256 }
  writeFileSync(join(repo, metadataName), JSON.stringify(metadata, null, 2) + '\n')
}
