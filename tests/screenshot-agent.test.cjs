const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { setTimeout } = require('node:timers/promises')
const loadSource = require('./load-source.cjs')

const { formatScreenshotAgentAnswer } = loadSource('src/main/screenshot-agent.ts')
const sandbox = loadSource('src/main/screenshot-agent-sandbox.ts')
const { readAgentFile } = sandbox
const source = Buffer.from('module.exports = (n) => n * 2\n')
const pythonSource = Buffer.from(
  'import json\nimport sys\n\ndef solve(n):\n    return n * 2\n\n' +
    'if __name__ == "__main__":\n    print(json.dumps(solve(*json.load(sys.stdin))))\n'
)
const hash = createHash('sha256').update(source).digest('hex')
const answer = {
  title: '翻倍',
  approach: '乘以二。',
  correctness: '对每个输入按题意翻倍。',
  timeComplexity: 'O(1)',
  spaceComplexity: 'O(1)'
}

test('the first fenced code block is the executed source and reports actual results', () => {
  const formatted = formatScreenshotAgentAnswer({
    answer,
    source,
    evidence: {
      test: {
        hash,
        sample: { hash, language: 'javascript', args: [3], actual: 6 },
        results: [
          { kind: 'result', args: [3], label: '翻倍', actual: 6, expected: 6, passed: true }
        ]
      }
    }
  })
  const firstFence = formatted.match(/^(`{3,})javascript\n([\s\S]+?)\n\1$/m)
  assert.equal(firstFence[2] + '\n', source.toString())
  assert.match(formatted, /1 项全部通过/)
  assert.match(formatted, /样例参数 ` \[3\] `，实际运行得到 ` 6 `/)
})

test('a failed test stays visible and a hash mismatch cannot label an edited answer as tested', () => {
  const evidence = {
    test: {
      hash,
      sample: { hash, language: 'javascript', args: [2], actual: 4 },
      results: [
        { kind: 'result', args: [2], label: '示例', actual: 4, expected: 4, passed: true },
        { kind: 'error', args: [3], label: '错误', expected: 6, error: '执行超时' }
      ]
    }
  }
  const formatted = formatScreenshotAgentAnswer({ answer, source, evidence })
  assert.match(formatted, /1 \/ 2 项通过/)
  assert.match(formatted, /错误 失败 · 参数 ` \[3\] ` · 执行超时/)
  assert.throws(
    () =>
      formatScreenshotAgentAnswer({
        answer,
        source: Buffer.from('module.exports = () => 0'),
        evidence
      }),
    /没有完成对最终代码的运行和测试/
  )
  assert.throws(
    () => formatScreenshotAgentAnswer({ answer, source, language: 'python', evidence }),
    /没有完成对最终代码的运行和测试/
  )
})

test('agent explanation cannot create a link to an ephemeral workspace file', () => {
  const markdown = formatScreenshotAgentAnswer({
    answer: { ...answer, approach: '第一段 [代码](./solution.cjs)\n\n第二段' },
    source,
    evidence: {
      test: {
        hash,
        sample: { hash, language: 'javascript', args: [3], actual: 6 },
        results: [
          { kind: 'result', args: [3], label: '翻倍', actual: 6, expected: 6, passed: true }
        ]
      }
    }
  })
  assert(markdown.includes('第一段 \\[代码\\]\\(./solution.cjs\\)\n\n第二段'))
})

test('agent file reads enforce the byte limit and reject symlinks on macOS', async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'shiping-agent-file-test-'))
  try {
    const file = path.join(root, 'solution.cjs')
    const symlink = path.join(root, 'symlink.cjs')
    await fs.writeFile(file, source)
    assert.deepEqual(await readAgentFile(file), source)
    await assert.rejects(readAgentFile(file, 10), /超过大小限制/)
    await t.test(
      'rejects symlinks on the Agent runtime platform',
      { skip: process.platform !== 'darwin' },
      async () => {
        await fs.symlink(file, symlink, 'file')
        await assert.rejects(readAgentFile(symlink))
      }
    )
  } finally {
    await fs.rm(root, { force: true, recursive: true })
  }
})

const macOnly = { skip: process.platform !== 'darwin' }
const javascript = { language: 'javascript', executable: '/test/node' }
const python = { language: 'python', executable: '/test/python3', library: '/test/python-lib' }
const available = (runtime, detail = 'Node.js v22.18.0') => ({
  language: runtime.language,
  available: true,
  detail,
  runtime
})

async function request(cwd, id, mode) {
  const requestPath = path.join(cwd, '.shiping-request')
  await fs.writeFile(requestPath, id + ' ' + mode)
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const reply = await fs.readFile(path.join(cwd, id + '.result'), 'utf8')
      return JSON.parse(reply)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    await setTimeout(25)
  }
  throw new Error('test fixture ran out of time waiting for broker response')
}

async function runAgentFixture({ statuses = [available(javascript)], cli, runProgram }) {
  const { runScreenshotAgent } = loadSource('src/main/screenshot-agent.ts', {
    './agent-process': {
      runBoundedProcess: async ({ cwd, args, input }) => {
        assert(args.includes('--image'))
        assert(input.includes('题面上的自定义输入'))
        await cli({ cwd, input })
        const events = [
          { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(answer) } },
          { type: 'turn.completed' }
        ]
        return {
          code: 0,
          stdout: events.map((event) => JSON.stringify(event)).join('\n'),
          stderr: ''
        }
      }
    },
    './screenshot-agent-sandbox': {
      ...sandbox,
      resolveAgentExecutable: async (name) => '/test/' + name,
      prepareAgentSandbox: async (root) => path.join(root, 'test-policy'),
      probeAgentRuntimes: async () => statuses,
      withAgentProgram: async (program, use) => use((mode, args) => runProgram(program, mode, args))
    }
  })
  let markdown = ''
  for await (const token of runScreenshotAgent({
    images: [{ data: 'aW1hZ2U=', mediaType: 'image/png' }],
    question: '题面上的自定义输入',
    signal: new AbortController().signal
  })) {
    markdown += token
  }
  return markdown
}

test(
  'the Agent request sequence verifies both the direct run output and the imported function',
  macOnly,
  async (t) => {
    for (const sampleMatches of [true, false]) {
      await t.test(
        sampleMatches ? 'matching outputs pass' : 'the direct run cannot silently differ',
        async () => {
          const modes = []
          const markdown = await runAgentFixture({
            cli: async ({ cwd }) => {
              await fs.writeFile(path.join(cwd, 'language.json'), '"javascript"')
              await fs.writeFile(path.join(cwd, 'solution.cjs'), source)
              await fs.writeFile(path.join(cwd, 'sample.json'), '[3]')
              assert.deepEqual(await request(cwd, '.request.sample01', 'solve'), {
                actual: sampleMatches ? 6 : 0,
                exitCode: 0
              })
              await fs.writeFile(
                path.join(cwd, 'cases.json'),
                JSON.stringify([{ label: '自定义输入', args: [3], expected: 6 }])
              )
              const tested = await request(cwd, '.request.test0001', 'test')
              assert.equal(tested.passed, sampleMatches ? 1 : 0)
            },
            runProgram: async ({ runtime, source: exactCode, env }, mode, args) => {
              modes.push(mode)
              assert.deepEqual(runtime, javascript)
              assert.deepEqual(exactCode, source)
              assert.equal(env, undefined)
              assert.deepEqual(args, [3])
              return mode === 'run' && !sampleMatches ? 0 : 6
            }
          })
          assert.deepEqual(modes, ['run', 'test'])
          if (sampleMatches) assert.match(markdown, /1 项全部通过/)
          else {
            assert.match(markdown, /0 \/ 1 项通过/)
            assert.match(markdown, /直接运行解法时，样例输出与预期不同/)
          }
          assert.match(markdown, /module.exports = \(n\) => n \* 2/)
        }
      )
    }
  }
)

test(
  'the Agent broker selects Python and binds the evidence to its language',
  macOnly,
  async () => {
    const modes = []
    const markdown = await runAgentFixture({
      statuses: [available(javascript), available(python, 'Python 3.9.6')],
      cli: async ({ cwd, input }) => {
        assert.match(input, /Python 3 \(python, Python 3\.9\.6\) → solution\.py/)
        const languageFile = path.join(cwd, 'language.json')
        await fs.writeFile(languageFile, '"python"')
        await fs.writeFile(path.join(cwd, 'solution.py'), pythonSource)
        await fs.writeFile(path.join(cwd, 'sample.json'), '[3]')
        assert.deepEqual(await request(cwd, '.request.sample01', 'solve'), {
          actual: 6,
          exitCode: 0
        })
        await fs.writeFile(
          path.join(cwd, 'cases.json'),
          JSON.stringify([
            { label: '正数', args: [3], expected: 6 },
            { label: '零', args: [0], expected: 0 }
          ])
        )

        // Matching bytes at a different language's path do not transfer the sample run.
        await fs.writeFile(path.join(cwd, 'solution.cjs'), pythonSource)
        await fs.writeFile(languageFile, '"javascript"')
        const wrongLanguage = await request(cwd, '.request.test0001', 'test')
        assert.match(wrongLanguage.error, /当前语言和源码/)

        await fs.writeFile(languageFile, '"python"')
        const tested = await request(cwd, '.request.test0002', 'test')
        assert.equal(tested.passed, 2)
      },
      runProgram: async ({ runtime, source }, mode, [input]) => {
        assert.deepEqual(runtime, python)
        assert.deepEqual(source, pythonSource)
        modes.push(mode)
        return input * 2
      }
    })
    assert.deepEqual(modes, ['run', 'test', 'test'])
    const firstFence = markdown.match(/^(`{3,})python\n([\s\S]+?)\n\1$/m)
    assert.ok(firstFence)
    assert.equal(firstFence[2] + '\n', pythonSource.toString())
    assert.match(markdown, /2 项全部通过/)
  }
)

test('an unavailable automatic runtime cannot produce a tested answer', macOnly, async () => {
  await assert.rejects(
    runAgentFixture({
      statuses: [
        available(javascript),
        { language: 'python', available: false, detail: 'missing' }
      ],
      cli: async ({ cwd, input }) => {
        assert.doesNotMatch(input, /→ solution\.py/)
        await fs.writeFile(path.join(cwd, 'language.json'), '"python"')
        const reply = await request(cwd, '.request.sample01', 'solve')
        assert.match(reply.error, /运行环境不可用.*JavaScript/)
      },
      runProgram: async () => assert.fail('An unavailable runtime must not be started')
    }),
    /运行环境不可用.*JavaScript/
  )
})
