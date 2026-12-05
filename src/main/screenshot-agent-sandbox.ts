import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, open, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { z } from 'zod'

const MAX_SOURCE_BYTES = 64 * 1024
const MAX_OUTPUT_BYTES = 24 * 1024
const PROCESS_TIMEOUT_MS = 4_000
const SANDBOX_EXEC = '/usr/bin/sandbox-exec'

// Code can read its own inputs and runtime libraries, with neither network nor process-fork
// rights. The separate execution directory contains no CLI credentials or agent files.
const POLICY = `
(version 1)
(deny default)
(import "/System/Library/Sandbox/Profiles/dyld-support.sb")
(allow process-exec (literal (param "NODE")))
(allow process-info* (target self))
(allow sysctl-read)
(allow system-mac-syscall (mac-policy-name "vnguard"))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))
(allow file-read-metadata file-test-existence
  (path-ancestors (param "NODE"))
  (path-ancestors (param "WORKSPACE")))
(allow file-read* file-map-executable
  (subpath "/System/Library")
  (subpath "/usr/lib")
  (subpath "/usr/share")
  (subpath "/opt/homebrew/Cellar")
  (subpath "/opt/homebrew/opt")
  (subpath "/usr/local/Cellar")
  (subpath "/usr/local/opt")
  (literal (param "NODE"))
  (subpath (param "WORKSPACE"))
  (literal "/private/etc/localtime")
  (literal "/dev/null")
  (literal "/dev/random")
  (literal "/dev/urandom"))
(allow file-write-data (literal "/dev/null"))
`

const HARNESS = `
const { readFileSync } = require('node:fs')
Promise.resolve().then(() => {
  const solve = require('./solution.cjs')
  if (typeof solve !== 'function') throw new Error('module.exports must be a function')
  return solve(...JSON.parse(readFileSync(0, 'utf8')))
}).then(result => {
  const json = JSON.stringify(result)
  if (json === undefined) throw new Error('The return value must be JSON')
  process.stdout.write(json + '\\n')
}).catch(error => {
  process.stderr.write(String(error?.message ?? error) + '\\n')
  process.exitCode = 1
})
`

type ProcessOptions = {
  executable: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  input: string
  timeout: number
  maxBytes: number
  signal: AbortSignal
}

export function runBoundedProcess({
  executable,
  args,
  cwd,
  env,
  input,
  timeout,
  maxBytes,
  signal
}: ProcessOptions): Promise<{ code: number | null; stdout: string; stderr: string }> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true
    })
    let failure: unknown
    let outputBytes = 0
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    const stop = (reason: unknown) => {
      if (failure) return
      failure = reason
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill('SIGKILL')
        }
      }
    }
    const abort = () => stop(signal.reason ?? new Error('已停止 Agent'))
    const timer = setTimeout(() => stop(new Error('Agent 运行超时')), timeout)
    signal.addEventListener('abort', abort, { once: true })
    const collect = (target: Buffer[], chunk: Buffer) => {
      outputBytes += chunk.length
      if (outputBytes <= maxBytes) target.push(chunk)
      else stop(new Error('Agent 输出超过大小限制'))
    }
    child.on('error', stop)
    child.stdout.on('data', (chunk: Buffer) => collect(stdout, chunk))
    child.stderr.on('data', (chunk: Buffer) => collect(stderr, chunk))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      if (failure) reject(failure)
      else
        resolve({
          code,
          stdout: Buffer.concat(stdout).toString(),
          stderr: Buffer.concat(stderr).toString()
        })
    })
  })
}

export async function resolveAgentExecutable(name: 'codex' | 'node'): Promise<string> {
  // Finder launches have a minimal PATH. Also check common user and Homebrew install directories.
  const directories = [
    ...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute),
    join(homedir(), '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin'
  ]
  for (const directory of new Set(directories)) {
    try {
      const file = await realpath(join(directory, name))
      if (!(await stat(file)).isFile()) continue
      await access(file, constants.X_OK)
      return file
    } catch {
      // Continue to the next install location.
    }
  }
  throw new Error(
    name === 'codex'
      ? '未找到 Codex CLI。请安装后在终端运行 codex login，再试一次。'
      : '未找到 Node.js。请安装 Node.js，再试一次。'
  )
}

/** Accept only bounded, regular files. The workspace's parent is outside the agent's write roots. */
export async function readAgentFile(file: string, maxBytes = MAX_SOURCE_BYTES): Promise<Buffer> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxBytes) throw new Error('Agent 文件格式无效或超过大小限制')
    const buffer = Buffer.alloc(maxBytes + 1)
    let offset = 0
    while (offset < buffer.byteLength) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.byteLength - offset, null)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset > maxBytes) throw new Error('Agent 文件超过大小限制')
    return buffer.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

const jsonValue = z.json()
export type AgentValue = z.infer<typeof jsonValue>
export const agentArgs = z.array(jsonValue).max(32)

export async function prepareAgentSandbox(root: string): Promise<string> {
  try {
    await access(SANDBOX_EXEC, constants.X_OK)
  } catch {
    throw new Error('此 macOS 系统缺少可用的 Seatbelt 沙箱，无法执行 Agent 代码。')
  }
  const policy = join(root, 'execution.sb')
  await writeFile(policy, POLICY, { mode: 0o600 })
  return policy
}

export async function executeAgentSolution({
  root,
  policy,
  node,
  source,
  args,
  mode,
  signal
}: {
  root: string
  policy: string
  node: string
  source: Buffer
  args: AgentValue[]
  mode: 'run' | 'test'
  signal: AbortSignal
}): Promise<AgentValue> {
  signal.throwIfAborted()
  const workspace = await mkdtemp(join(root, 'execution-'))
  try {
    await Promise.all([
      writeFile(join(workspace, 'solution.cjs'), source, { mode: 0o600 }),
      writeFile(join(workspace, 'execute.cjs'), HARNESS, { mode: 0o600 })
    ])
    const { code, stdout, stderr } = await runBoundedProcess({
      executable: SANDBOX_EXEC,
      args: [
        '-f',
        policy,
        '-D',
        'WORKSPACE=' + workspace,
        '-D',
        'NODE=' + node,
        node,
        '--max-old-space-size=64',
        mode === 'run' ? 'solution.cjs' : 'execute.cjs'
      ],
      cwd: workspace,
      env: { PATH: '/usr/bin:/bin', HOME: workspace, TMPDIR: workspace, OPENSSL_CONF: '/dev/null' },
      input: JSON.stringify(args),
      timeout: PROCESS_TIMEOUT_MS,
      maxBytes: MAX_OUTPUT_BYTES,
      signal
    })
    if (code !== 0) throw new Error(stderr.trim().slice(0, 400) || '沙箱中的代码执行失败')
    return jsonValue.parse(JSON.parse(stdout))
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
}
