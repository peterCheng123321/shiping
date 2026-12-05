const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { createLoader } = require('./load-source.cjs')

function fixture(t) {
  const load = createLoader()
  const { useSolutionStore, useSolutionView } = load('src/renderer/src/lib/store/solution.ts')
  const { useAppStore } = load('src/renderer/src/lib/store/app.ts')
  const setShown = (mainWindowShown) => useAppStore.setState({ mainWindowShown })
  setShown(true)
  const { subscribeToSolution } = load('src/renderer/src/coder/solution-stream.ts')
  const listeners = new Map()
  const api = {}
  for (const event of [
    'SolutionChunk',
    'ReasoningChunk',
    'ScreenshotsUpdated',
    'SolutionClear',
    'CaptureFeedback',
    'ReasoningRoundStart',
    'AiLoadingStart',
    'AiLoadingEnd',
    'SolutionDuration',
    'SolutionMetrics',
    'SolutionComplete',
    'SolutionStopped',
    'SolutionError'
  ]) {
    api['on' + event] = (callback) => listeners.set(event, callback)
    api['remove' + event + 'Listener'] = () => listeners.delete(event)
  }

  const frames = new Map()
  const timers = new Map()
  let nextFrame = 0
  const previousWindow = global.window
  global.window = {
    api,
    requestAnimationFrame(callback) {
      frames.set(++nextFrame, callback)
      return nextFrame
    },
    cancelAnimationFrame: (id) => frames.delete(id),
    setTimeout(callback) {
      timers.set(++nextFrame, callback)
      return nextFrame
    },
    clearTimeout: (id) => timers.delete(id)
  }
  const unsubscribe = subscribeToSolution()
  t.after(() => {
    unsubscribe()
    global.window = previousWindow
    assert.equal(listeners.size, 0)
    assert.equal(frames.size, 0)
    assert.equal(timers.size, 0)
  })
  return {
    emit: (name, ...args) => listeners.get(name)(...args),
    state: useSolutionStore.getState,
    view: useSolutionView.getState,
    setShown,
    frames,
    timers,
    runTimers() {
      for (const [id, callback] of timers) {
        timers.delete(id)
        callback()
      }
    },
    paint() {
      for (const [id, callback] of frames) {
        frames.delete(id)
        callback()
      }
    }
  }
}

test('the first reasoning and answer text each publish immediately in every round', (t) => {
  const { emit, state, frames, paint } = fixture(t)
  emit('SolutionClear')
  emit('AiLoadingStart')
  emit('ReasoningChunk', '  ')
  emit('ReasoningChunk', '想')
  assert.equal(state().currentRound.reasoning, '  想')
  assert.equal(frames.size, 0)
  emit('ReasoningChunk', '好了')
  emit('SolutionChunk', '')
  emit('SolutionChunk', '\n')
  assert.equal(frames.size, 1)
  emit('SolutionChunk', '答')
  assert.equal(state().currentRound.reasoning, '  想好了')
  assert.equal(state().currentRound.answer, '\n答')
  assert.equal(frames.size, 0)

  emit('SolutionChunk', '一')
  emit('SolutionChunk', '二')
  assert.equal(frames.size, 1)
  assert.equal(state().currentRound.answer, '\n答')
  paint()
  assert.equal(state().currentRound.answer, '\n答一二')

  state().setRoundOpen(0, true)
  emit('SolutionChunk', '三')
  emit('ReasoningRoundStart', true)
  const history = state().previousRounds
  assert.equal(history[0].answer, '\n答一二三')
  assert.equal(state().roundOpen[0], true)
  assert.equal(frames.size, 0)
  assert.equal(state().currentRound.divider, true)
  emit('SolutionChunk', '下')
  assert.equal(state().currentRound.answer, '下')
  emit('SolutionChunk', '文')
  emit('SolutionComplete')
  assert.equal(state().currentRound.answer, '下文')
  assert.equal(state().previousRounds, history)
  assert.equal(state().isLoading, false)
})

test('hiding during a stream defers painting and restores complete rounds and partial text', (t) => {
  const { emit, state, view, frames, setShown } = fixture(t)
  emit('SolutionChunk', '正')
  emit('SolutionChunk', '文')
  assert.equal(frames.size, 1)
  const visible = view()
  setShown(false)
  assert.equal(frames.size, 0)
  emit('ReasoningChunk', '推理')
  emit('ReasoningRoundStart', true)
  emit('ScreenshotsUpdated', ['preview'], 2)
  emit('SolutionChunk', '追加')
  assert.equal(view(), visible)
  assert.equal(frames.size, 0)

  setShown(true)
  assert.deepEqual(view().previousRounds[0], { answer: '正文', reasoning: '推理', divider: false })
  assert.equal(view().currentRound.answer, '追加')
  assert.equal(view().screenshotTotal, 2)
  assert.equal(view(), state())

  setShown(false)
  emit('SolutionChunk', '不保留')
  emit('SolutionClear')
  emit('SolutionChunk', '新回答')
  emit('SolutionError', '离线')
  setShown(true)
  assert.equal(view().previousRounds.length, 0)
  assert.equal(view().currentRound.answer, '新回答')
  assert.equal(view().errorMessage, '离线')
})

test('long Markdown batches after the first text, releases its timer on hide and flushes the final tail', (t) => {
  t.mock.method(performance, 'now', () => 100)
  const { emit, state, frames, timers, runTimers, paint, setShown } = fixture(t)
  const long = '长'.repeat(600)
  emit('SolutionClear')
  emit('ReasoningChunk', long)
  emit('ReasoningChunk', '后续')
  assert.equal(timers.size, 1)
  // The first actual answer can arrive while a long reasoning update is waiting.
  emit('SolutionChunk', '答')
  assert.equal(state().currentRound.answer, '答')
  assert.equal(state().currentRound.reasoning, long + '后续')
  assert.equal(timers.size, 0)
  emit('SolutionChunk', '一')
  emit('SolutionChunk', '二')
  assert.equal(timers.size, 1)
  assert.equal(frames.size, 0)
  runTimers()
  assert.equal(frames.size, 1)
  paint()
  assert.equal(state().currentRound.answer, '答一二')
  emit('SolutionChunk', '三')
  setShown(false)
  assert.equal(timers.size, 0)
  emit('SolutionChunk', '四')
  setShown(true)
  assert.equal(state().currentRound.answer, '答一二三四')
  emit('SolutionChunk', '五')
  assert.equal(timers.size, 1)
  emit('SolutionComplete')
  assert.equal(timers.size, 0)
  assert.equal(state().currentRound.answer, '答一二三四五')
  emit('ReasoningRoundStart', true)
  emit('SolutionChunk', '新')
  assert.equal(state().currentRound.answer, '新')
})

test('a replacement drops old queued text, while stop and error retain their own final text', (t) => {
  const { emit, state, frames, paint } = fixture(t)
  emit('SolutionChunk', '旧')
  emit('SolutionChunk', '待写入')
  emit('SolutionClear')
  paint()
  assert.equal(state().currentRound.answer, '')
  emit('ScreenshotsUpdated', ['preview'], 1)
  emit('AiLoadingStart')
  emit('SolutionChunk', '新')
  emit('SolutionChunk', '正文')
  emit('SolutionStopped')
  assert.equal(state().currentRound.answer, '新正文')
  assert.equal(frames.size, 0)

  emit('ReasoningRoundStart', false)
  emit('ReasoningChunk', '推')
  emit('ReasoningChunk', '理')
  emit('SolutionError', '断开')
  assert.equal(state().currentRound.reasoning, '推理')
  assert.equal(state().currentRound.answer, '')
  assert.equal(state().previousRounds[0].answer, '新正文')
  assert.equal(state().screenshotTotal, 1)
  assert.equal(state().errorMessage, '断开')
  assert.equal(frames.size, 0)
})

test('the failed question and its recovery stay in the same round across hidden-window updates', (t) => {
  const { emit, state, setShown, view } = fixture(t)
  emit('CaptureFeedback', { kind: 'capturing' })
  assert.equal(view().capture.kind, 'capturing')
  emit('SolutionStopped')
  assert.equal(view().capture, null)
  const failure = {
    kind: 'failed',
    action: 'takeScreenshot',
    message: '未取到画面',
    permissionSettings: false
  }
  emit('CaptureFeedback', failure)
  assert.equal(view().capture, failure)
  emit('SolutionClear')
  emit('SolutionChunk', 'first answer')
  const question = { kind: 'followUp', id: 3, question: '如果 id 为空呢？' }
  emit('ReasoningRoundStart', true, question)
  emit('AiLoadingStart')
  emit('SolutionChunk', 'partial')
  emit('SolutionError', '密钥无效', question.id)
  const history = state().previousRounds
  assert.deepEqual(state().currentRound.prompt, { ...question, error: '密钥无效' })
  assert.equal(state().errorMessage, null)
  setShown(false)
  emit('ReasoningRoundStart', true, question)
  emit('AiLoadingStart')
  emit('SolutionChunk', 'recovered')
  emit('SolutionComplete')
  setShown(true)
  assert.equal(view().previousRounds, history)
  assert.equal(view().currentRound.answer, 'recovered')
  assert.equal(view().currentRound.prompt, question)
  assert.equal(view().currentRound.prompt.error, undefined)
})

test('typed snips and follow-ups keep their own questions alongside the right answers', (t) => {
  const { emit, view } = fixture(t)
  const first = { kind: 'screenshot', question: '第一张图说明了什么？' }
  const followUp = { kind: 'followUp', id: 1, question: '这个结论适用于空数组吗？' }
  const appended = { kind: 'screenshot', question: '第二张图增加了哪个条件？' }
  emit('SolutionClear', first)
  const conversation = view().conversationId
  emit('SolutionChunk', '第一张的回答')
  emit('ReasoningRoundStart', true, followUp)
  emit('SolutionChunk', '追问的回答')
  emit('ReasoningRoundStart', false, appended)
  emit('SolutionChunk', '第二张的回答')
  emit('ReasoningRoundStart', false)
  assert.deepEqual(
    view().previousRounds.map(({ prompt, answer }) => [prompt, answer]),
    [
      [first, '第一张的回答'],
      [followUp, '追问的回答'],
      [appended, '第二张的回答']
    ]
  )
  assert.equal(view().currentRound.prompt, undefined)
  assert.equal(view().conversationId, conversation)
  emit('SolutionClear')
  assert.notEqual(view().conversationId, conversation)
  assert.equal(view().previousRounds.length, 0)
  assert.equal(view().currentRound.prompt, undefined)
})

test('the gallery labels the retained thumbnails by their position in the full conversation', () => {
  const { Screenshots } = createLoader()('src/renderer/src/coder/Screenshots.tsx')
  const render = (screenshots, total, display = 'gallery') =>
    renderToStaticMarkup(createElement(Screenshots, { screenshots, total, display }))
  const previews = ['two', 'three', 'four', 'five', 'six']
  const labels = [2, 3, 4, 5, 6].map((number) => `第 ${number} 张截图`)
  const gallery = render(previews, 6)
  assert.deepEqual(
    Array.from(gallery.matchAll(/alt="([^"]+)"/g), (match) => match[1]),
    labels
  )
  assert.deepEqual(
    Array.from(gallery.matchAll(/>(第 \d+ 张截图)</g), (match) => match[1]),
    labels
  )
  assert.match(gallery, /共 6 张，显示最近 5 张/)
  assert.match(render(['new'], 1), /alt="第 1 张截图"/)
  const count = render(previews, 6, 'count')
  assert.match(count, /6 张截图/)
  assert.doesNotMatch(count, /<img/)
  assert.equal(render(previews, 6, 'none'), '')
})

test('metrics follow the owning round, survive a hidden window and roll up on a new conversation', (t) => {
  const { emit, view, setShown } = fixture(t)
  emit('SolutionClear')
  emit('ScreenshotsUpdated', ['one'], 1)
  const first = {
    status: 'complete',
    firstTokenMs: 400,
    inputTokens: 500,
    cachedInputTokens: 0,
    outputTokens: 80
  }
  emit('SolutionMetrics', first)
  const question = { kind: 'followUp', id: 4, question: '继续' }
  emit('ReasoningRoundStart', true, question)
  emit('SolutionMetrics', { status: 'error', durationMs: 150 })
  emit('ReasoningRoundStart', true, question)
  assert.equal(view().currentRound.metrics, undefined)
  setShown(false)
  const second = {
    status: 'complete',
    firstTokenMs: 200,
    inputTokens: 1500,
    cachedInputTokens: 1000,
    outputTokens: 40
  }
  emit('SolutionMetrics', second)
  setShown(true)
  assert.deepEqual(
    view().previousRounds.map((r) => r.metrics),
    [first]
  )
  assert.equal(view().currentRound.metrics, second)
  emit('SolutionClear')
  assert.equal(view().metricHistory[0].id, 1)
  assert.deepEqual(
    view().metricHistory[0].rounds.map((r) => r.metrics),
    [first, second]
  )
  assert.deepEqual(view().metricHistory[0].summary, {
    rounds: 2,
    firstTokenMs: 300,
    cachePercent: 50,
    cacheReports: 2,
    outputTokens: 120,
    outputReports: 2,
    outputRate: undefined,
    rateReports: 0
  })
  assert.equal(view().currentRound.metrics, undefined)
})

test('paging uses the current reading height after a resize and respects reduced motion', (t) => {
  const listeners = new Map()
  let reducedMotion = false
  const previousWindow = global.window
  global.window = {
    innerHeight: 900,
    matchMedia: () => ({ matches: reducedMotion }),
    api: {
      onScrollPageUp: (callback) => listeners.set('up', callback),
      onScrollPageDown: (callback) => listeners.set('down', callback),
      removeScrollPageUpListener: () => listeners.delete('up'),
      removeScrollPageDownListener: () => listeners.delete('down')
    }
  }
  t.after(() => {
    global.window = previousWindow
  })
  let unmount
  const load = createLoader({
    react: {
      useEffect: (effect) => {
        unmount = effect()
      }
    }
  })
  const { usePanelPaging } = load('src/renderer/src/lib/use-panel-paging.ts')
  const scrolls = []
  const panel = { clientHeight: 500, scrollBy: (options) => scrolls.push(options) }
  usePanelPaging({ current: panel })
  listeners.get('down')()
  panel.clientHeight = 160
  reducedMotion = true
  listeners.get('up')()
  assert.deepEqual(scrolls, [
    { top: 380, behavior: 'smooth' },
    { top: -80, behavior: 'instant' }
  ])
  unmount()
  assert.equal(listeners.size, 0)
})

test('only a screen recording denial offers macOS settings, and the IPC accepts no URL', async () => {
  let permission = 'granted'
  const links = []
  const handlers = new Map()
  const load = createLoader({
    electron: {
      ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
      systemPreferences: { getMediaAccessStatus: () => permission },
      shell: { openExternal: (url) => links.push(url) }
    },
    './settings': { settings: {} }
  })
  const { describeScreenCaptureError } = load('src/main/take-screenshot.ts')
  const unknown = new Error('未取得屏幕图像')
  assert.equal(describeScreenCaptureError(unknown).permissionSettings, false)
  permission = 'denied'
  const isMac = process.platform === 'darwin'
  assert.equal(describeScreenCaptureError(unknown).permissionSettings, isMac)
  assert.equal(await handlers.get('openScreenRecordingSettings')(null, 'ignored'), isMac)
  assert.deepEqual(
    links,
    isMac ? ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'] : []
  )
})

test('snips keep the DIP-sized PNG for the model and make a separate gallery preview', () => {
  const load = createLoader({
    electron: { ipcMain: { handle: () => undefined } },
    './settings': { settings: {} }
  })
  const { cropScreenshot } = load('src/main/take-screenshot.ts')
  const resizes = []
  function bitmap(width, height) {
    return {
      getSize: () => ({ width, height }),
      isEmpty: () => !width || !height,
      crop: (rect) => bitmap(rect.width, rect.height),
      resize: (size) => {
        resizes.push(size)
        return bitmap(size.width, size.height)
      },
      toPNG: () => Buffer.from(`${width}x${height}`)
    }
  }
  const area = { x: 0, y: 0, width: 1, height: 1 }
  const display = { size: { width: 800, height: 1 } }
  const decodeSize = (data) => Buffer.from(data, 'base64').toString()
  const thin = cropScreenshot(bitmap(800, 1), display, area)
  assert.equal(decodeSize(thin.upload.data), '800x1')
  assert.equal(decodeSize(thin.thumbnail), '320x1')
  assert.deepEqual(resizes, [{ width: 320, height: 1 }])

  resizes.length = 0
  const small = cropScreenshot(bitmap(400, 200), { size: { width: 200, height: 100 } }, area)
  assert.equal(small.readPng().toString(), '200x100')
  assert.equal(small.thumbnail, small.upload.data)
  assert.deepEqual(resizes, [{ width: 200, height: 100, quality: 'best' }])
})
