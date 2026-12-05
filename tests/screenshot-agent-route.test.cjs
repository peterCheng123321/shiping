const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter, once } = require('node:events')
const load = require('./load-source.cjs')

const voiceText = 'private voice transcript'
const agentAnswer = '# 完整答案\n\n```js\nmodule.exports = () => 42\n```\n\n测试通过'

function fixture(t, overrides = {}) {
  const handlers = new Map()
  const ipc = new EventEmitter()
  const sent = []
  const agentRequests = []
  const modelRequests = []
  const completedAnswers = []
  const settings = { apiKey: '', screenshotAgentEnabled: false, snipMode: 'ask', ...overrides }
  const state = { inCoderPage: true, inConversationPage: false, inSettingsPage: false }
  const noop = () => {}
  const makeCapture = (id) => ({
    upload: { data: `img-${id}`, mediaType: 'image/png' },
    thumbnail: `thumb-${id}`
  })
  let captures = 0
  let voiceCleared = 0
  let runAgent = async function* () {
    yield agentAnswer
  }

  const previousWindow = global.mainWindow
  global.mainWindow = {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    getPosition: () => [100, 100],
    setPosition: noop,
    setIgnoreMouseEvents: noop,
    setAlwaysOnTop: noop,
    moveTop: noop,
    focus: noop,
    webContents: {
      send(channel, ...args) {
        sent.push([channel, ...args])
        ipc.emit(channel, ...args)
      }
    }
  }
  t.after(() => {
    global.mainWindow = previousWindow
  })
  t.mock.method(global, 'setInterval', () => 1)
  t.mock.method(global, 'clearInterval', noop)

  load('src/main/shortcuts.ts', {
    electron: {
      ipcMain: { handle: (channel, callback) => handlers.set(channel, callback) },
      screen: { getAllDisplays: () => [{ bounds: { x: 0, y: 0, width: 1000 } }] }
    },
    './window-privacy': { applyContentProtection: noop, setWindowOpacity: noop },
    './toolbar-window': { showToolbar: noop, hideToolbar: noop, sendToToolbar: noop },
    './mini-bar-window': {
      isMiniBarVisible: () => false,
      hideMiniBar: noop,
      miniBarModeOf: () => null
    },
    './take-screenshot': { takeScreenshot: async () => makeCapture(++captures) },
    './region-picker': {
      pickScreenshot: async () => ({
        screenshot: makeCapture(++captures),
        ask: true,
        releasedAt: performance.now()
      })
    },
    './save-screenshot': { saveScreenshotToDisk: noop },
    './save-code': { handleFinishedAnswer: (answer) => completedAnswers.push(answer) },
    './ai': {
      async *getSolutionStream(messages, _signal, query) {
        modelRequests.push({ messages: structuredClone(messages), query })
        yield { kind: 'text', delta: 'model screenshot answer' }
      },
      async *getFollowUpStream(messages, question) {
        modelRequests.push({ messages: structuredClone(messages), question })
        yield { kind: 'text', delta: 'model follow-up' }
      }
    },
    './screenshot-agent': {
      async *runScreenshotAgent(request) {
        agentRequests.push(request)
        yield* runAgent(request)
      }
    },
    './conversation': {},
    './state': { state, setPageChangeHandler: noop, inModePage: () => true },
    './settings': {
      settings,
      getModeProfile: () => ({ apiKey: settings.apiKey }),
      onSettingsChanged: noop
    },
    './transcription': {
      getTranscriptionText: () => voiceText,
      clearTranscriptionText: () => {
        voiceCleared++
      },
      onTranscriptionStart: noop,
      onTranscriptionEnd: noop,
      onTranscriptionError: noop
    },
    './mobile-sync': {
      hasMobileViewers: () => false,
      onMobileViewersChanged: noop,
      markMobileDirty: noop,
      onMobileCommand: noop,
      registerMobileSource: noop
    }
  })

  const invoke = (channel, ...args) => handlers.get(channel)({ sender: {} }, ...args)
  const trigger = (action) => assert.equal(invoke('triggerAction', action), true)
  const waitFor = (channel) => once(ipc, channel, { signal: AbortSignal.timeout(1500) })
  function triggerAndWait(action, channel = 'solution-complete') {
    const result = waitFor(channel)
    trigger(action)
    return result
  }

  return {
    settings,
    agentRequests,
    modelRequests,
    completedAnswers,
    sent,
    invoke,
    trigger,
    triggerAndWait,
    waitFor,
    captures: () => captures,
    voiceCleared: () => voiceCleared,
    setAgent: (run) => {
      runAgent = run
    }
  }
}

test('the normal screenshot backend still requires an API key and retains the regular transcript', async (t) => {
  const f = fixture(t)
  const [error] = await f.triggerAndWait('takeScreenshot', 'solution-error')
  assert.match(error, /API Key/)
  assert.equal(f.captures(), 0)
  assert.equal(f.modelRequests.length, 0)
  assert.equal(f.agentRequests.length, 0)

  f.settings.apiKey = 'test-key'
  await f.triggerAndWait('takeScreenshot')
  assert.equal(f.modelRequests[0].query, voiceText)
  assert.match(f.modelRequests[0].messages[0].content[0].text, /private voice transcript/)

  f.settings.screenshotAgentEnabled = true
  await f.triggerAndWait('appendScreenshot')
  assert.deepEqual(await f.invoke('sendFollowUpQuestion', '普通追问'), { success: true })
  assert.equal(f.modelRequests.length, 3)
  assert.equal(f.modelRequests.at(-1).question, '普通追问')
  assert.equal(f.agentRequests.length, 0)

  f.settings.apiKey = ''
  await f.triggerAndWait('takeScreenshot')
  assert.equal(f.agentRequests.length, 1)
  assert.deepEqual(f.agentRequests[0].images, [{ data: 'img-3', mediaType: 'image/png' }])
})

test('Agent gets the held snip and typed question without a model key or private transcription', async (t) => {
  const f = fixture(t, { screenshotAgentEnabled: true, screenshotAgentLanguage: 'python' })
  await f.triggerAndWait('snipScreenshot', 'snip-question')

  // Switching in settings after capture does not change the backend of the held snip.
  f.settings.screenshotAgentEnabled = false
  const sent = f.waitFor('solution-complete')
  f.invoke('sendSnipQuestion', '用样例 nums=[1,2,3] 跑一次')
  await sent
  assert.match(f.agentRequests[0].question, /用样例 nums=\[1,2,3\] 跑一次/)
  assert.equal(f.agentRequests[0].language, 'python')
  assert.deepEqual(f.agentRequests[0].images, [{ data: 'img-1', mediaType: 'image/png' }])
  assert.deepEqual(f.completedAnswers, [agentAnswer])
  assert.deepEqual(
    f.sent.find(([channel]) => channel === 'solution-chunk'),
    ['solution-chunk', agentAnswer]
  )

  f.settings.screenshotAgentLanguage = 'cpp'
  await f.triggerAndWait('appendScreenshot')
  assert.deepEqual(await f.invoke('sendFollowUpQuestion', '再测试重复元素'), { success: true })
  const bothImages = [
    { data: 'img-1', mediaType: 'image/png' },
    { data: 'img-2', mediaType: 'image/png' }
  ]
  assert.deepEqual(f.agentRequests[1].images, bothImages)
  assert.deepEqual(f.agentRequests[2].images, bothImages)
  assert.deepEqual(
    f.agentRequests.map(({ language }) => language),
    ['python', 'python', 'python']
  )
  assert.match(f.agentRequests[2].question, /再测试重复元素/)
  for (const { question } of f.agentRequests)
    assert.doesNotMatch(question, /private voice transcript/)
  assert.equal(f.voiceCleared(), 0)
  assert.equal(f.modelRequests.length, 0)
  assert.equal(f.completedAnswers.length, 3)

  assert.match((await f.triggerAndWait('takeScreenshot', 'solution-error'))[0], /API Key/)
  f.settings.apiKey = 'test-key'
  await f.triggerAndWait('takeScreenshot')
  assert.equal(f.modelRequests.length, 1)
  assert.equal(f.agentRequests.length, 3)
})

test('stopping an Agent round aborts its signal and discards the late final answer', async (t) => {
  const f = fixture(t, { screenshotAgentEnabled: true })
  let started
  let finish
  const entered = new Promise((resolve) => {
    started = resolve
  })
  const late = new Promise((resolve) => {
    finish = resolve
  })
  f.setAgent(async function* (request) {
    started(request)
    await late
    yield 'late answer'
  })

  const stopped = f.waitFor('solution-stopped')
  f.trigger('takeScreenshot')
  const { signal } = await entered
  assert.equal(f.invoke('stopSolutionStream'), true)
  assert.equal(signal.aborted, true)
  finish()
  await stopped
  assert.deepEqual(f.completedAnswers, [])
  assert.ok(
    !f.sent.some(([channel]) => channel === 'solution-complete' || channel === 'solution-chunk')
  )
})
