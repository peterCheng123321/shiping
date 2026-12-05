const { test } = require('node:test')
const assert = require('node:assert/strict')
const load = require('./load-source.cjs')

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setup(t, initialSettings = {}) {
  const handlers = new Map()
  const registered = new Map()
  const sent = []
  const clipboardWrites = []
  let clipboardImpl = async (text) => {
    clipboardWrites.push(text)
  }
  const noop = () => {}
  const state = { inCoderPage: true, inConversationPage: false, inSettingsPage: false }
  let miniVisible = false
  let viewers = false
  let onPageChange = noop
  let onViewersChanged = noop
  let screenshotCounter = 0
  let capture = async () => {
    const id = ++screenshotCounter
    return { upload: { data: `img-${id}`, mediaType: 'image/png' }, thumbnail: `thumb-${id}` }
  }
  const mobileSources = new Map()
  const miniBarSender = { id: 'mini-bar' }

  const settings = {
    codeCopyToClipboard: false,
    clipboardContent: 'code',
    codeAutoSave: false,
    codeSaveDir: '',
    dashscopeApiKey: '',
    ...initialSettings
  }

  const unconfiguredStream = () => {
    throw new Error('Unexpected stream call')
  }
  let solutionStreamFactory = unconfiguredStream
  let followUpStreamFactory = unconfiguredStream

  const window = {
    visible: true,
    isDestroyed: () => false,
    isMinimized: () => false,
    isVisible() {
      return this.visible
    },
    isFocused: () => false,
    getPosition: () => [100, 100],
    setPosition: noop,
    getOpacity: () => 1,
    setOpacity: noop,
    setContentProtection: noop,
    setIgnoreMouseEvents: noop,
    setAlwaysOnTop: noop,
    moveTop: noop,
    hide() {
      this.visible = false
    },
    showInactive() {
      this.visible = true
    },
    show() {
      this.visible = true
    },
    webContents: {
      send: (channel, ...args) => {
        sent.push([channel, ...args])
      }
    }
  }

  const previousWindow = global.mainWindow
  global.mainWindow = window
  t.after(() => {
    global.mainWindow = previousWindow
  })
  t.mock.method(global, 'setInterval', () => 1)
  t.mock.method(global, 'clearInterval', noop)

  // Advance performance.now by 1000ms per test call when checking multiple presses,
  // or keep real performance.now and test key repeat explicitly.
  const api = load('src/main/shortcuts.ts', {
    electron: {
      app: { hide: noop },
      ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
      globalShortcut: {
        register: (key, cb) => {
          registered.set(key, cb)
          return true
        },
        unregister: (key) => {
          registered.delete(key)
        },
        isRegistered: (key) => registered.has(key)
      },
      screen: { getAllDisplays: () => [{ bounds: { x: 0, y: 0, width: 1920 } }] },
      clipboard: {
        writeText: (text) => clipboardImpl(text)
      }
    },
    './toolbar-window': {
      showToolbar: noop,
      hideToolbar: noop,
      setToolbarWanted: noop,
      reassertToolbarTopMost: noop,
      sendToToolbar: noop,
      setToolbarSuppressed: noop,
      setToolbarWidth: noop
    },
    './mini-bar-window': {
      showMiniBar: () => {
        miniVisible = true
      },
      hideMiniBar: () => {
        miniVisible = false
      },
      isMiniBarVisible: () => miniVisible,
      miniBarModeOf: (sender) => (sender === miniBarSender ? 'screenshot' : null),
      moveMiniBar: noop,
      updateMiniBarState: noop
    },
    './take-screenshot': {
      takeScreenshot: (signal) => capture(signal),
      describeScreenCaptureError: (err) => ({ message: err.message, permissionSettings: false })
    },
    './region-picker': { pickCaptureRegion: async () => null },
    './save-screenshot': { saveScreenshotToDisk: noop },
    './ai': {
      getSolutionStream: (messages, signal, query) =>
        solutionStreamFactory(messages, signal, query),
      getFollowUpStream: (messages, question, signal) =>
        followUpStreamFactory(messages, question, signal)
    },
    './conversation': { requestHint: () => true, stopHints: () => false, clearConversation: noop },
    './state': {
      state,
      inModePage: () => state.inCoderPage || state.inConversationPage,
      setPageChangeHandler: (fn) => {
        onPageChange = fn
      }
    },
    './settings': {
      settings,
      getModeProfile: () => ({ apiKey: settings.apiKey ?? 'test-key' }),
      onSettingsChanged: noop
    },
    './transcription': {
      getTranscriptionText: () => '',
      clearTranscriptionText: noop,
      onTranscriptionStart: noop,
      onTranscriptionEnd: noop,
      onTranscriptionError: noop
    },
    './mobile-sync': {
      hasMobileViewers: () => viewers,
      onMobileViewersChanged: (fn) => {
        onViewersChanged = fn
      },
      markMobileDirty: noop,
      pageMobile: noop,
      onMobileCommand: noop,
      registerMobileSource: (mode, get) => mobileSources.set(mode, get)
    }
  })

  const copyKey = 'CommandOrControl+Shift+C'
  handlers.get('initShortcuts')(null, {
    copyAnswer: { action: 'copyAnswer', key: copyKey },
    takeScreenshot: { action: 'takeScreenshot', key: 'CommandOrControl+Enter' },
    appendScreenshot: { action: 'appendScreenshot', key: 'CommandOrControl+Shift+Enter' },
    stopSolutionStream: { action: 'stopSolutionStream', key: 'CommandOrControl+.' },
    toggleMiniBar: { action: 'toggleMiniBar', key: 'CommandOrControl+Shift+H' },
    hideOrShowMainWindow: { action: 'hideOrShowMainWindow', key: 'CommandOrControl+H' }
  })

  let now = 1000
  const mockNow = t.mock.method(performance, 'now', () => {
    now += 1000
    return now
  })

  function countSent(channel) {
    return sent.filter(([ch]) => ch === channel).length
  }

  async function waitForSent(channel, previousCount, timeoutMs = 1000) {
    const deadline = Date.now() + timeoutMs
    while (countSent(channel) <= previousCount) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for IPC ${channel}`)
      await new Promise((r) => setTimeout(r, 1))
    }
  }

  async function press(key) {
    const cb = registered.get(key)
    assert.ok(cb, `Shortcut ${key} is not registered`)
    const prev = key === copyKey ? countSent('answer-copied') : 0
    cb()
    if (key === copyKey) await waitForSent('answer-copied', prev)
  }

  async function triggerAndWait(key, completionChannel) {
    const prev = countSent(completionChannel)
    const cb = registered.get(key)
    assert.ok(cb, `Shortcut ${key} is not registered`)
    cb()
    await waitForSent(completionChannel, prev)
  }

  return {
    api,
    handlers,
    miniBarSender,
    registered,
    sent,
    state,
    settings,
    clipboardWrites,
    mockNow,
    setCapture: (fn) => {
      capture = fn
    },
    mobileAnswer: () => mobileSources.get('screenshot')(),
    setClipboardImpl: (fn) => {
      clipboardImpl = fn
    },
    setSolutionStream: (fn) => {
      solutionStreamFactory = fn
    },
    setFollowUpStream: (fn) => {
      followUpStreamFactory = fn
    },
    setViewers: (watching) => {
      viewers = watching
      onViewersChanged()
    },
    pageChanged: () => onPageChange(),
    record: (enabled) => handlers.get('setShortcutRecording')(null, enabled),
    pressCopy: () => press(copyKey),
    triggerAndWait,
    countSent,
    waitForSent,
    lastCopiedEvent: () => sent.filter(([ch]) => ch === 'answer-copied').at(-1)?.[1],
    copyKey
  }
}

test('copyAnswer scope is live only on screenshot page when visible/miniBar/mobile-viewed and not recording', (t) => {
  const f = setup(t)
  assert.equal(!!f.api.registeredShortcut('copyAnswer'), true)

  // Recording disables shortcuts on settings page
  f.state.inCoderPage = false
  f.state.inSettingsPage = true
  f.pageChanged()
  assert.equal(!!f.api.registeredShortcut('copyAnswer'), false)

  // Conversation page disables screenshot shortcut
  f.state.inSettingsPage = false
  f.state.inConversationPage = true
  f.pageChanged()
  assert.equal(!!f.api.registeredShortcut('copyAnswer'), false)

  // Back to screenshot page, hidden window without viewers releases it
  f.state.inConversationPage = false
  f.state.inCoderPage = true
  f.pageChanged()
  assert.equal(!!f.api.registeredShortcut('copyAnswer'), true)

  f.api.hideMainWindow()
  assert.equal(!!f.api.registeredShortcut('copyAnswer'), false)

  // With phones watching, screenshot page actions stay live even while hidden
  f.setViewers(true)
  assert.equal(!!f.api.registeredShortcut('copyAnswer'), true)
  f.setViewers(false)
  assert.equal(!!f.api.registeredShortcut('copyAnswer'), false)

  // Mini bar keeps it live, shortcut recording releases it
  f.api.revealMainWindow(global.mainWindow)
  f.registered.get('CommandOrControl+Shift+H')()
  assert.equal(!!f.api.registeredShortcut('copyAnswer'), true)

  f.state.inSettingsPage = true
  f.record(true)
  assert.equal(!!f.api.registeredShortcut('copyAnswer'), false)
  f.record(false)
  f.state.inSettingsPage = false
  assert.equal(!!f.api.registeredShortcut('copyAnswer'), true)
})

test('append keeps the original images for every turn and sends only five thumbnails to the page', async (t) => {
  const f = setup(t)
  let history
  f.setSolutionStream(async function* (messages) {
    history = structuredClone(messages)
    yield { kind: 'text', delta: '回答' }
  })
  for (let i = 1; i <= 6; i++) {
    const key = i === 1 ? 'CommandOrControl+Enter' : 'CommandOrControl+Shift+Enter'
    await f.triggerAndWait(key, 'solution-complete')
    const turns = history.filter((message) => message.role === 'user')
    assert.deepEqual(
      turns.map((message) => message.content.find((part) => part.type === 'image').image),
      Array.from({ length: i }, (_, index) => `img-${index + 1}`)
    )
    if (i > 1) assert.match(turns.at(-1).content[0].text, /结合之前所有截图/)
  }
  const galleries = f.sent.filter(([channel]) => channel === 'screenshots-updated')
  assert.equal(galleries.length, 6)
  assert.deepEqual(galleries.at(-1).slice(1), [
    ['thumb-2', 'thumb-3', 'thumb-4', 'thumb-5', 'thumb-6'],
    6
  ])
  assert.equal(f.countSent('screenshot-taken'), 0)
  assert.deepEqual(
    f.sent.filter(([channel]) => channel === 'reasoning-round-start').map(([, divider]) => divider),
    [true, false, false, false, false]
  )
})

test('capture failure preserves the conversation and a cancelled or superseded capture cannot replace it', async (t) => {
  const f = setup(t)
  const act = (action) => f.handlers.get('triggerAction')({ sender: null }, action)
  f.setSolutionStream(async function* () {
    yield { kind: 'text', delta: 'first' }
  })
  await f.triggerAndWait('CommandOrControl+Enter', 'solution-complete')
  const pending = deferred()
  let pendingSignal
  f.setCapture((signal) => {
    pendingSignal = signal
    return pending.promise
  })
  act('appendScreenshot')
  assert.deepEqual(f.sent.at(-1), ['capture-feedback', { kind: 'capturing' }])
  assert.equal(f.handlers.get('stopSolutionStream')(), true)
  assert.equal(pendingSignal.aborted, true)
  pending.reject(new Error('late failure'))
  await new Promise(setImmediate)
  assert.equal(f.mobileAnswer().status, 'stopped')
  assert.equal(f.mobileAnswer().screenshots, 1)

  const older = deferred()
  let olderSignal
  f.setCapture((signal) => {
    olderSignal = signal
    return older.promise
  })
  act('takeScreenshot')
  f.setCapture(async () => {
    throw new Error('no display')
  })
  act('appendScreenshot')
  assert.equal(olderSignal.aborted, true)
  await new Promise(setImmediate)
  older.resolve({ upload: { data: 'stale', mediaType: 'image/png' }, thumbnail: 'stale' })
  await new Promise(setImmediate)
  const failures = f.sent.filter(
    ([ch, payload]) => ch === 'capture-feedback' && payload?.kind === 'failed'
  )
  assert.deepEqual(failures, [
    [
      'capture-feedback',
      {
        kind: 'failed',
        message: 'no display',
        permissionSettings: false,
        action: 'appendScreenshot'
      }
    ]
  ])
  assert.equal(f.mobileAnswer().text, 'first')
  assert.equal(f.countSent('solution-clear'), 1)
  f.setCapture(async () => ({
    upload: { data: 'second', mediaType: 'image/png' },
    thumbnail: 'second'
  }))
  act(failures[0][1].action)
  await f.waitForSent('solution-complete', 1)
  assert.equal(f.mobileAnswer().screenshots, 2)
})

test('failed follow-ups retry once in their own round with the current key and no duplicate history', async (t) => {
  const f = setup(t)
  f.setSolutionStream(async function* () {
    yield { kind: 'text', delta: 'first' }
  })
  await f.triggerAndWait('CommandOrControl+Enter', 'solution-complete')
  const send = (q) => f.handlers.get('sendFollowUpQuestion')(null, q)
  const retry = (id) => f.handlers.get('retryFollowUp')(null, id)
  const question = '对象按哪个字段去重？'
  f.setFollowUpStream(async function* () {
    yield { kind: 'text', delta: 'partial' }
    throw new Error('offline')
  })
  assert.equal((await send(question)).success, false)
  const round = f.sent.find(([channel]) => channel === 'reasoning-round-start')[2]
  assert.equal(round.question, question)
  assert.equal(f.sent.find(([ch]) => ch === 'solution-error')[2], round.id)
  assert.match(f.mobileAnswer().text, /partial$/)

  f.settings.apiKey = ''
  assert.equal((await send(question)).success, false)
  assert.match(f.mobileAnswer().error, /API Key/)
  assert.doesNotMatch(f.mobileAnswer().text, /partial/)
  f.settings.apiKey = 'corrected'
  const gate = deferred()
  let calls = 0
  let history
  f.setFollowUpStream(async function* (messages, q) {
    calls++
    assert.equal(q, question)
    history = messages
    assert.equal(messages.length, 2)
    await gate.promise
    yield { kind: 'text', delta: 'recovered' }
  })
  const accepted = retry(round.id)
  assert.equal((await retry(round.id)).success, false)
  gate.resolve()
  assert.equal((await accepted).success, true)
  assert.equal(calls, 1)
  assert.equal(history.length, 4)
  assert.equal(history[2].content[0].text, question)
  assert.equal(f.mobileAnswer().text, 'first\n\n---\n\nrecovered')
  assert.equal((await retry(round.id)).success, false)
  assert.ok(
    f.sent
      .filter(([ch]) => ch === 'reasoning-round-start')
      .every((event) => event[2].id === round.id)
  )

  f.settings.apiKey = ''
  await send('不能带进新对话')
  const staleId = f.sent.filter(([ch]) => ch === 'reasoning-round-start').at(-1)[2].id
  f.settings.apiKey = 'corrected'
  await f.triggerAndWait('CommandOrControl+Enter', 'solution-complete')
  assert.equal((await retry(staleId)).success, false)
})

test('copyAnswer is not repeatable within 600ms and handles empty/error states', async (t) => {
  const f = setup(t)
  await f.pressCopy()
  assert.deepEqual(f.clipboardWrites, [])
  assert.deepEqual(f.lastCopiedEvent(), { ok: false, reason: 'empty' })

  f.setSolutionStream(async function* () {
    yield { kind: 'text', delta: '```js\nconsole.log(1)\n```' }
  })
  await f.triggerAndWait('CommandOrControl+Enter', 'solution-complete')

  // Freeze performance.now step < 600ms to verify key-repeat suppression
  f.mockNow.mock.mockImplementation(() => 5000)
  await f.pressCopy()
  const countAfterFirst = f.clipboardWrites.length
  f.registered.get(f.copyKey)()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(f.clipboardWrites.length, countAfterFirst)

  // Restore advancing time and verify clipboard write error payload
  let nextNow = 10000
  f.mockNow.mock.mockImplementation(() => {
    nextNow += 1000
    return nextNow
  })
  f.setClipboardImpl(async () => {
    throw new Error('denied')
  })
  await f.pressCopy()
  assert.deepEqual(f.lastCopiedEvent(), { ok: false, reason: 'error' })
})

test('copyAnswer copies streaming, reasoning-excluded, stopped, and completed answers', async (t) => {
  const f = setup(t, { clipboardContent: 'code' })
  const gate = deferred()

  f.setSolutionStream(async function* () {
    yield { kind: 'reasoning', delta: '```python\nignored_reasoning()\n```\nthinking...' }
    yield { kind: 'text', delta: '思路如下：\n```python\ndef solve():\n    return 42' }
    await gate.promise
    yield { kind: 'text', delta: '\n```\n完成。' }
  })

  const prevChunk = f.countSent('solution-chunk')
  const prevStopped = f.countSent('solution-stopped')
  f.registered.get('CommandOrControl+Enter')()
  await f.waitForSent('solution-chunk', prevChunk)

  // During streaming: reasoning is ignored, partial code block (unterminated fence) is copied
  await f.pressCopy()
  assert.equal(f.clipboardWrites.at(-1), 'def solve():\n    return 42')
  assert.deepEqual(f.lastCopiedEvent(), { ok: true, kind: 'code' })

  // Stop stream mid-way -> partial answer stays copyable
  f.registered.get('CommandOrControl+.')()
  gate.resolve()
  await f.waitForSent('solution-stopped', prevStopped)

  f.settings.clipboardContent = 'answer'
  await f.pressCopy()
  assert.equal(f.clipboardWrites.at(-1), '思路如下：\n```python\ndef solve():\n    return 42')
  assert.deepEqual(f.lastCopiedEvent(), { ok: true, kind: 'answer' })
})

test('copyAnswer preserves shorter backtick lines inside the tested source fence', async (t) => {
  const f = setup(t, { clipboardContent: 'code' })
  const source = ['function solve() {', '  /*', '```', '  */', '  return 1', '}'].join('\n')
  f.setSolutionStream(async function* () {
    yield { kind: 'text', delta: '````javascript\n' + source + '\n````' }
  })
  await f.triggerAndWait('CommandOrControl+Enter', 'solution-complete')
  await f.pressCopy()
  assert.equal(f.clipboardWrites.at(-1), source)
})

test('copyAnswer supports completed fallback, round-2 isolation, round-1 fallback before text, and reset on new screenshot', async (t) => {
  const f = setup(t, { clipboardContent: 'code' })

  // Round 1: answer without code block -> fallback
  f.setSolutionStream(async function* () {
    yield { kind: 'text', delta: 'Round 1 explanation only' }
  })
  await f.triggerAndWait('CommandOrControl+Enter', 'solution-complete')

  await f.pressCopy()
  assert.equal(f.clipboardWrites.at(-1), 'Round 1 explanation only')
  assert.deepEqual(f.lastCopiedEvent(), { ok: true, kind: 'fallback' })

  // Round 2 follow-up: still reasoning, no text yet -> falls back to Round 1
  const round2Gate = deferred()
  f.setFollowUpStream(async function* () {
    yield { kind: 'reasoning', delta: 'thinking round 2' }
    await round2Gate.promise
    yield { kind: 'text', delta: 'Round 2:\n```ts\nconst x = 2\n```' }
  })
  const prevReasoning = f.countSent('reasoning-chunk')
  const prevRound2Complete = f.countSent('solution-complete')
  const followUpPromise = f.handlers.get('sendFollowUpQuestion')(null, 'follow up')
  await f.waitForSent('reasoning-chunk', prevReasoning)

  await f.pressCopy()
  assert.equal(f.clipboardWrites.at(-1), 'Round 1 explanation only')
  assert.deepEqual(f.lastCopiedEvent(), { ok: true, kind: 'fallback' })

  // Round 2 streams text -> copies ONLY Round 2 (no Round 1, no ---)
  round2Gate.resolve()
  await followUpPromise
  await f.waitForSent('solution-complete', prevRound2Complete)

  await f.pressCopy()
  assert.equal(f.clipboardWrites.at(-1), 'const x = 2')
  assert.deepEqual(f.lastCopiedEvent(), { ok: true, kind: 'code' })

  f.settings.clipboardContent = 'answer'
  await f.pressCopy()
  assert.equal(f.clipboardWrites.at(-1), 'Round 2:\n```ts\nconst x = 2\n```')
  assert.deepEqual(f.lastCopiedEvent(), { ok: true, kind: 'answer' })

  // Round 3 appendScreenshot: errors before emitting any text -> falls back to Round 2
  f.setSolutionStream(async function* () {
    yield { kind: 'reasoning', delta: 'still thinking' }
    throw new Error('network down')
  })
  await f.triggerAndWait('CommandOrControl+Shift+Enter', 'solution-error')
  await f.pressCopy()
  assert.equal(f.clipboardWrites.at(-1), 'Round 2:\n```ts\nconst x = 2\n```')

  // Round 4 appendScreenshot: errors after emitting partial text -> copies Round 4 partial text
  f.setSolutionStream(async function* () {
    yield { kind: 'text', delta: 'Partial round 4' }
    throw new Error('stream dropped')
  })
  await f.triggerAndWait('CommandOrControl+Shift+Enter', 'solution-error')
  await f.pressCopy()
  assert.equal(f.clipboardWrites.at(-1), 'Partial round 4')
  assert.deepEqual(f.lastCopiedEvent(), { ok: true, kind: 'answer' })

  // New screenshot resets everything -> empty before new round emits text
  const newRoundGate = deferred()
  f.setSolutionStream(async function* () {
    yield { kind: 'reasoning', delta: 'new question thinking' }
    await newRoundGate.promise
    yield { kind: 'text', delta: 'Brand new answer' }
  })
  const prevNewReasoning = f.countSent('reasoning-chunk')
  const prevNewComplete = f.countSent('solution-complete')
  f.registered.get('CommandOrControl+Enter')()
  await f.waitForSent('reasoning-chunk', prevNewReasoning)

  await f.pressCopy()
  assert.deepEqual(f.lastCopiedEvent(), { ok: false, reason: 'empty' })

  newRoundGate.resolve()
  await f.waitForSent('solution-complete', prevNewComplete)
  await f.pressCopy()
  assert.equal(f.clipboardWrites.at(-1), 'Brand new answer')
  assert.deepEqual(f.lastCopiedEvent(), { ok: true, kind: 'answer' })
})

test('useShortcutsStore merges copyAnswer onto persisted v5 shortcuts without bumping version', () => {
  const saved = new Map([
    [
      'interview-coder-shortcuts',
      JSON.stringify({
        state: {
          shortcuts: {
            takeScreenshot: {
              action: 'takeScreenshot',
              key: 'CommandOrControl+1',
              defaultKey: 'CommandOrControl+Enter',
              category: 'Screenshot'
            }
          }
        },
        version: 5
      })
    ]
  ])
  const previousStorage = global.localStorage
  global.localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: (key) => saved.delete(key)
  }
  try {
    for (const [isMac, expectedKey] of [
      [false, 'CommandOrControl+Shift+C'],
      [true, 'Alt+Shift+C']
    ]) {
      const { useShortcutsStore } = load('src/renderer/src/lib/store/shortcuts.ts', {
        '../utils/env': {
          isMac,
          platformAlt: isMac ? 'Alt' : 'CommandOrControl'
        }
      })
      const { shortcuts } = useShortcutsStore.getState()
      assert.equal(shortcuts.takeScreenshot.key, 'CommandOrControl+1')
      assert.deepEqual(shortcuts.copyAnswer, {
        action: 'copyAnswer',
        key: expectedKey,
        defaultKey: expectedKey,
        category: 'Screenshot'
      })
    }
  } finally {
    if (previousStorage === undefined) delete global.localStorage
    else global.localStorage = previousStorage
  }
})

test('copyAnswer is an opt-in screenshot toolbar button and triggerAction respects mode and mini bar', async (t) => {
  const { TOOLBAR_LAYOUT, MINI_BAR_LAYOUT, toolbarActions } = load('src/shared/toolbar.ts')

  const screenshotSlot = TOOLBAR_LAYOUT.screenshot.find((slot) => slot.action === 'copyAnswer')
  assert.deepEqual(screenshotSlot, { action: 'copyAnswer', defaultOn: false })
  assert.equal(
    TOOLBAR_LAYOUT.conversation.some((slot) => slot.action === 'copyAnswer'),
    false
  )
  assert.equal(MINI_BAR_LAYOUT.screenshot.includes('copyAnswer'), false)
  assert.equal(MINI_BAR_LAYOUT.conversation.includes('copyAnswer'), false)
  assert.equal(toolbarActions('screenshot', {}).includes('copyAnswer'), false)
  assert.equal(
    toolbarActions('screenshot', { screenshot: { copyAnswer: true } }).includes('copyAnswer'),
    true
  )

  const f = setup(t)
  f.setSolutionStream(async function* () {
    yield { kind: 'text', delta: 'Here:\n```py\nprint(42)\n```' }
  })
  await f.triggerAndWait('CommandOrControl+Enter', 'solution-complete')

  // Status bar / overlay toolbar click on screenshot page copies and emits answer-copied
  const prevCount = f.countSent('answer-copied')
  const okScreenshot = f.handlers.get('triggerAction')({ sender: { id: 'main' } }, 'copyAnswer')
  assert.equal(okScreenshot, true)
  await f.waitForSent('answer-copied', prevCount)
  assert.equal(f.clipboardWrites.at(-1), 'print(42)')
  assert.deepEqual(f.lastCopiedEvent(), { ok: true, kind: 'code' })

  // Mini bar never offers copyAnswer
  const okMiniBar = f.handlers.get('triggerAction')({ sender: f.miniBarSender }, 'copyAnswer')
  assert.equal(okMiniBar, false)

  // Conversation mode does not offer copyAnswer
  f.state.inCoderPage = false
  f.state.inConversationPage = true
  f.pageChanged()
  const okConversation = f.handlers.get('triggerAction')({ sender: { id: 'main' } }, 'copyAnswer')
  assert.equal(okConversation, false)
})
