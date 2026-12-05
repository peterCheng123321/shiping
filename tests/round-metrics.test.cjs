const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const load = require('./load-source.cjs')

const { RoundMeter } = load('src/main/round-meter.ts')
const { cachePercent, tokensPerSecond, answerTokensPerSecond, summarizeRounds } = load(
  'src/shared/round-metrics.ts'
)

test('first model output, first answer and generation speed use independent milestones', () => {
  const meter = new RoundMeter(100, { count: 2, bytes: 4096 })
  assert.equal(meter.observe({ kind: 'text', delta: ' ' }, 150), false)
  assert.equal(meter.observe({ kind: 'reasoning', delta: '想' }, 200), true)
  assert.equal(meter.observe({ kind: 'reasoning', delta: '法' }, 300), false)
  assert.equal(meter.observe({ kind: 'text', delta: '正' }, 450), true)
  meter.observe({ kind: 'text', delta: '文' }, 700)
  meter.usage = { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 25, reasoningTokens: 15 }
  const metrics = meter.snapshot('complete', 1100)
  assert.equal(metrics.firstTokenMs, 100)
  assert.equal(metrics.firstAnswerMs, 350)
  assert.equal(metrics.durationMs, 1000)
  assert.equal(tokensPerSecond(metrics), 50)
  assert.equal(answerTokensPerSecond(metrics), 40)
  assert.equal(cachePercent(metrics), 80)
  assert.deepEqual(metrics.images, { count: 2, bytes: 4096 })
  const oneChunk = new RoundMeter(0)
  oneChunk.observe({ kind: 'text', delta: '全部' }, 10)
  oneChunk.usage = { outputTokens: 2 }
  assert.equal(tokensPerSecond(oneChunk.snapshot('complete', 500)), undefined)
  const stopped = new RoundMeter(200).snapshot('stopped', 280)
  assert.equal(stopped.firstTokenMs, undefined)
  assert.equal(stopped.outputTokens, undefined)
  assert.equal(stopped.durationMs, 80)
})

test('provider bursts and unstreamed reasoning do not inflate round or session rates', () => {
  const burst = new RoundMeter(0)
  burst.observe({ kind: 'text', delta: '32' }, 5000)
  burst.observe({ kind: 'text', delta: '31' }, 5000.1)
  burst.usage = { outputTokens: 42, reasoningTokens: 31 }
  const short = burst.snapshot('complete', 5050)
  assert.equal(short.outputTokens, 42)
  assert.equal(tokensPerSecond(short), undefined)

  const answer = new RoundMeter(0)
  answer.observe({ kind: 'text', delta: '第一段' }, 4000)
  answer.observe({ kind: 'text', delta: '最后一段' }, 4750)
  answer.usage = { outputTokens: 100, reasoningTokens: 25 }
  const long = answer.snapshot('complete', 4800)
  assert.equal(long.reasoningStreamed, false)
  assert.equal(tokensPerSecond(long), 100)
  assert.equal(answerTokensPerSecond({ ...long, answerGenerationMs: 0.1 }), undefined)
  const summary = summarizeRounds([short, long])
  assert.equal(summary.outputTokens, 142)
  assert.equal(summary.outputRate, 100)
  assert.equal(summary.rateReports, 1)
})

test('session comparisons weight cache by input tokens and keep missing reports distinct from zero', () => {
  const summary = summarizeRounds([
    {
      status: 'complete',
      inputTokens: 900,
      cachedInputTokens: 900,
      outputTokens: 20,
      generationMs: 100,
      firstTokenMs: 100
    },
    {
      status: 'complete',
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 0,
      generationMs: 900,
      firstTokenMs: 200
    },
    { status: 'complete', firstTokenMs: 300, generationMs: 500 },
    { status: 'stopped', inputTokens: 300, outputTokens: 500 },
    undefined
  ])
  assert.deepEqual(summary, {
    rounds: 3,
    firstTokenMs: 200,
    cachePercent: 90,
    cacheReports: 2,
    outputTokens: 20,
    outputReports: 2,
    outputRate: 20,
    rateReports: 2
  })
  assert.equal(summarizeRounds([{ status: 'complete' }]).outputTokens, undefined)
})

function adapter(serve) {
  const ai = load('src/main/ai.ts', {
    './settings': {
      settings: {},
      getModeProfile: () => ({
        apiBaseURL: 'http://fixture.invalid/v1',
        apiKey: 'fixture',
        model: 'fixture'
      })
    },
    './knowledge': { getKnowledgePrompt: () => '' },
    './external-knowledge': {
      getExternalReference: async () => '',
      withReference: (messages) => messages
    },
    './api-fetch': { apiFetch: (_url, init) => serve(JSON.parse(init.body)) }
  })
  return async () => {
    const chunks = []
    for await (const chunk of ai.getSolutionStream([{ role: 'user', content: 'fixture' }]))
      chunks.push(chunk)
    assert.equal(
      chunks
        .filter((c) => c.kind === 'text')
        .map((c) => c.delta)
        .join(''),
      '回答'
    )
    return chunks.find((c) => c.kind === 'usage').usage
  }
}

function stream(usage) {
  const chunk = (choices, extra = {}) =>
    'data: ' +
    JSON.stringify({
      id: 'fixture',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'fixture',
      choices,
      ...extra
    }) +
    '\n\n'
  const choices = (delta, finish_reason = null) => [{ index: 0, delta, finish_reason }]
  const events =
    chunk(choices({ reasoning_content: '先想' })) +
    chunk(choices({ content: '回答' })) +
    chunk(choices({}, 'stop')) +
    (usage ? chunk([], { usage }) : '') +
    'data: [DONE]\n\n'
  return new Response(events, { headers: { 'Content-Type': 'text/event-stream' } })
}

test('the installed AI SDK forwards usage-only trailers, legacy cache hits, zeros and missing usage', async () => {
  let usage
  const call = adapter((body) => {
    assert.equal(body.stream_options.include_usage, true)
    return stream(usage)
  })
  usage = {
    prompt_tokens: 200,
    completion_tokens: 30,
    total_tokens: 230,
    prompt_tokens_details: { cached_tokens: 0 },
    prompt_cache_hit_tokens: 99,
    completion_tokens_details: { reasoning_tokens: 7 }
  }
  assert.deepEqual(await call(), {
    inputTokens: 200,
    outputTokens: 30,
    cachedInputTokens: 0,
    reasoningTokens: 7
  })
  usage = { prompt_tokens: 200, completion_tokens: 30, prompt_cache_hit_tokens: 80 }
  assert.equal((await call()).cachedInputTokens, 80)
  usage = undefined
  const absent = await call()
  assert.equal(absent.outputTokens, undefined)
  assert.equal(absent.cachedInputTokens, undefined)
})

test('a gateway explicitly rejecting stream_options keeps answering and is only probed once', async () => {
  const bodies = []
  const call = adapter((body) => {
    bodies.push(body)
    return body.stream_options
      ? new Response(JSON.stringify({ error: { message: 'Unknown field stream_options' } }), {
          status: 400
        })
      : stream()
  })
  await call()
  await call()
  assert.deepEqual(
    bodies.map((b) => b.stream_options?.include_usage),
    [true, undefined, undefined]
  )
  assert.deepEqual(bodies[0].messages, bodies[1].messages)
})

test('rich screenshots encode one reusable JPEG and produce a lossless local PNG only on demand', () => {
  const { cropScreenshot } = load('src/main/take-screenshot.ts', {
    electron: { ipcMain: { handle: () => undefined } },
    './settings': { settings: {} }
  })
  let fullPng = 0,
    fullJpeg = 0
  function bitmap(width, height) {
    return {
      getSize: () => ({ width, height }),
      isEmpty: () => false,
      crop: (r) => bitmap(r.width, r.height),
      resize: (s) => bitmap(s.width, s.height),
      toJPEG: (q) => {
        assert.equal(q, 90)
        if (height === 900) fullJpeg++
        return Buffer.alloc(2048, 2)
      },
      toPNG: () => {
        if (height === 900) fullPng++
        return Buffer.alloc(16384, 1)
      }
    }
  }
  const captured = cropScreenshot(
    bitmap(1600, 900),
    { size: { width: 1600, height: 900 } },
    { x: 0, y: 0, width: 1, height: 1 }
  )
  assert.equal(captured.upload.mediaType, 'image/jpeg')
  assert.equal(fullJpeg, 1)
  assert.equal(fullPng, 0)
  assert.equal(captured.readPng()[0], 1)
  assert.equal(captured.readPng()[0], 1)
  assert.equal(fullPng, 1)
})

test('rapid screenshots keep each lossless save even when their timestamps coincide', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shiping-screenshot-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 5, 12, 30) })
  const { saveScreenshotToDisk } = load('src/main/save-screenshot.ts', {
    './settings': { settings: { screenshotAutoSave: true }, screenshotSaveDir: () => dir }
  })
  const originals = ['first', 'second', 'third']
  await Promise.all(originals.map((value) => saveScreenshotToDisk(() => Buffer.from(value))))
  const names = (await fs.readdir(dir)).sort()
  assert.deepEqual(names, ['20261205_123000.png', '20261205_123000_2.png', '20261205_123000_3.png'])
  const saved = await Promise.all(names.map((name) => fs.readFile(path.join(dir, name), 'utf8')))
  assert.deepEqual(saved.sort(), originals.sort())
})
