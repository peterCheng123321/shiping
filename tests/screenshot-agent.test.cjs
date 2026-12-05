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
        sample: { hash, args: [3], actual: 6 },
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
      sample: { hash, args: [2], actual: 4 },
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
})

test('agent explanation cannot create a link to an ephemeral workspace file', () => {
  const markdown = formatScreenshotAgentAnswer({
    answer: { ...answer, approach: '第一段 [代码](./solution.cjs)\n\n第二段' },
    source,
    evidence: {
      test: {
        hash,
        sample: { hash, args: [3], actual: 6 },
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

test(
  'the Agent request sequence verifies both the direct run output and the imported function',
  {
    skip: process.platform !== 'darwin'
  },
  async (t) => {
    for (const sampleMatches of [true, false]) {
      await t.test(
        sampleMatches ? 'matching outputs pass' : 'the direct run cannot silently differ',
        async () => {
          const modes = []
          const request = async (cwd, id, mode) => {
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
          const { runScreenshotAgent } = loadSource('src/main/screenshot-agent.ts', {
            './screenshot-agent-sandbox': {
              ...sandbox,
              resolveAgentExecutable: async (name) => '/usr/bin/' + name,
              prepareAgentSandbox: async (root) => path.join(root, 'test-policy'),
              runBoundedProcess: async ({ cwd, args, input }) => {
                assert(args.includes('--image'))
                assert(input.includes('题面上的自定义输入'))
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
                const events = [
                  {
                    type: 'item.completed',
                    item: { type: 'agent_message', text: JSON.stringify(answer) }
                  },
                  { type: 'turn.completed' }
                ]
                return {
                  code: 0,
                  stdout: events.map((event) => JSON.stringify(event)).join('\n'),
                  stderr: ''
                }
              },
              executeAgentSolution: async ({ mode, source: exactCode, args, env }) => {
                modes.push(mode)
                assert.deepEqual(exactCode, source)
                assert.equal(env, undefined)
                assert.deepEqual(args, [3])
                return mode === 'run' && !sampleMatches ? 0 : 6
              }
            }
          })
          const signal = new AbortController().signal
          let markdown = ''
          for await (const token of runScreenshotAgent({
            images: [{ data: 'aW1hZ2U=', mediaType: 'image/png' }],
            question: '题面上的自定义输入',
            signal
          })) {
            markdown += token
          }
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
