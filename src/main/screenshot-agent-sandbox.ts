import { constants } from 'node:fs'
import { access, mkdtemp, open, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { z } from 'zod'
import type { AgentLanguage, AgentRuntimeStatus } from '../shared/screenshot-agent-runtime'
import { runBoundedProcess } from './agent-process'
import {
  compileAgentProgram,
  resolveAgentCompiler,
  type AgentCompiler
} from './screenshot-agent-compiler'
import pythonHarness from './agent-python-harness.py?raw'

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
(allow process-exec (literal (param "EXECUTABLE")))
(allow process-info* (target self))
(allow sysctl-read)
(allow system-mac-syscall (mac-policy-name "vnguard"))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))
(allow file-read-metadata file-test-existence
  (path-ancestors (param "EXECUTABLE"))
  (path-ancestors (param "RUNTIME_LIBRARY"))
  (path-ancestors (param "WORKSPACE")))
(allow file-read* file-map-executable
  (subpath "/System/Library")
  (subpath "/usr/lib")
  (subpath "/usr/share")
  (subpath "/opt/homebrew/Cellar")
  (subpath "/opt/homebrew/opt")
  (subpath "/usr/local/Cellar")
  (subpath "/usr/local/opt")
  (literal (param "EXECUTABLE"))
  (subpath (param "RUNTIME_LIBRARY"))
  (subpath (param "WORKSPACE"))
  (literal "/private/etc/localtime")
  (literal "/dev/null")
  (literal "/dev/random")
  (literal "/dev/urandom"))
(allow file-write-data (literal "/dev/null"))
`

const HARNESS = `
const { readFileSync } = require('node:fs')
Promise.resolve().then(async () => {
  const { default: solve } = await import('./' + process.argv[2])
  if (typeof solve !== 'function') throw new Error('The solution must export a function')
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

export async function resolveAgentExecutable(name: 'codex' | 'node' | 'python3'): Promise<string> {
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
      : name === 'python3'
        ? '未找到 Python 3。请安装 Python 3，再试一次。'
        : '未找到 Node.js。请安装 Node.js 22 或更新版本，再试一次。'
  )
}

export const AGENT_SOURCE_FILES = {
  javascript: 'solution.cjs',
  typescript: 'solution.ts',
  python: 'solution.py',
  c: 'solution.c',
  cpp: 'solution.cpp'
} satisfies Record<AgentLanguage, string>

export type AgentRuntime =
  | { language: 'javascript' | 'typescript'; executable: string }
  | { language: 'python'; executable: string; library: string }
  | { language: 'c' | 'cpp'; toolchain: AgentCompiler }

type RuntimeProbe =
  | (AgentRuntimeStatus & { available: true; runtime: AgentRuntime })
  | (AgentRuntimeStatus & { available: false })

async function probeTool(executable: string, args: string[], signal: AbortSignal): Promise<string> {
  const cwd = tmpdir()
  const result = await runBoundedProcess({
    executable,
    args,
    cwd,
    env: { PATH: '/usr/bin:/bin', HOME: cwd, TMPDIR: cwd, OPENSSL_CONF: '/dev/null' },
    input: '',
    timeout: PROCESS_TIMEOUT_MS,
    maxBytes: 4096,
    signal
  })
  if (result.code !== 0) throw new Error('工具链未安装或无法启动')
  return (result.stdout || result.stderr).trim()
}

async function resolvePython(signal: AbortSignal) {
  let executable = await resolveAgentExecutable('python3')
  let library = '/dev/null'
  if (executable === '/usr/bin/python3') {
    // Apple's shim and framework launcher spawn a child. Use the framework binary directly.
    try {
      const path = await probeTool('/usr/bin/xcrun', ['--find', 'python3'], signal)
      if (!isAbsolute(path) || path === executable) throw new Error('Python framework unavailable')
      const versionDirectory = dirname(dirname(await realpath(path)))
      executable = await realpath(
        join(versionDirectory, 'Resources/Python.app/Contents/MacOS/Python')
      )
      library = versionDirectory
    } catch {
      signal.throwIfAborted()
      throw new Error('Apple Python 3 不可用，请安装命令行工具或独立的 Python 3。')
    }
  }
  const version = await probeTool(executable, ['-I', '-B', '-S', '--version'], signal)
  if (!/^Python 3\./.test(version)) throw new Error('需要 Python 3。')
  return { executable, library, version }
}

export async function probeAgentRuntimes(signal: AbortSignal): Promise<RuntimeProbe[]> {
  const node = resolveAgentExecutable('node').then(async (executable) => {
    const version = await probeTool(executable, ['--version'], signal)
    const [, major = '', minor = ''] = /^v(\d+)\.(\d+)/.exec(version) ?? []
    if (Number(major) < 22) throw new Error('需要 Node.js 22 或更新版本。')
    return { executable, version, typescript: Number(major) > 22 || Number(minor) >= 18 }
  })
  const python = resolvePython(signal)
  const compiler = resolveAgentCompiler(signal)
  const checks: [AgentLanguage, Promise<{ runtime: AgentRuntime; detail: string }>][] = [
    [
      'javascript',
      node.then(({ executable, version }) => ({
        runtime: { language: 'javascript', executable },
        detail: `Node.js ${version}`
      }))
    ],
    [
      'typescript',
      node.then(({ executable, version, typescript }) => {
        if (!typescript) throw new Error('TypeScript 需要 Node.js 22.18 或更新版本。')
        return { runtime: { language: 'typescript', executable }, detail: `Node.js ${version}` }
      })
    ],
    [
      'python',
      python.then(({ executable, library, version }) => ({
        runtime: { language: 'python', executable, library },
        detail: version
      }))
    ],
    [
      'c',
      compiler.then((toolchain) => ({
        runtime: { language: 'c', toolchain },
        detail: 'Apple Clang · C17'
      }))
    ],
    [
      'cpp',
      compiler.then((toolchain) => ({
        runtime: { language: 'cpp', toolchain },
        detail: 'Apple Clang · C++17'
      }))
    ]
  ]
  return Promise.all(
    checks.map(async ([language, result]): Promise<RuntimeProbe> => {
      try {
        return { language, available: true, ...(await result) }
      } catch (error) {
        signal.throwIfAborted()
        return {
          language,
          available: false,
          detail: error instanceof Error ? error.message : String(error)
        }
      }
    })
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

type RunAgentProgram = (mode: 'run' | 'test', args: AgentValue[]) => Promise<AgentValue>

export async function withAgentProgram<T>(
  {
    root,
    policy,
    runtime,
    source,
    signal
  }: {
    root: string
    policy: string
    runtime: AgentRuntime
    source: Buffer
    signal: AbortSignal
  },
  runCases: (run: RunAgentProgram) => Promise<T>
): Promise<T> {
  signal.throwIfAborted()
  const workspace = await mkdtemp(join(root, 'execution-'))
  try {
    const filename = AGENT_SOURCE_FILES[runtime.language]
    await writeFile(join(workspace, filename), source, { mode: 0o600 })
    let executable: string
    if ('toolchain' in runtime) {
      executable = await compileAgentProgram({
        workspace,
        toolchain: runtime.toolchain,
        language: runtime.language,
        filename,
        signal
      })
    } else {
      executable = runtime.executable
      const python = runtime.language === 'python'
      await writeFile(
        join(workspace, python ? 'execute.py' : 'execute.cjs'),
        python ? pythonHarness : HARNESS,
        { mode: 0o600 }
      )
    }
    return await runCases(async (mode, args) => {
      let stdin = JSON.stringify(args)
      let command: string[] = []
      if ('toolchain' in runtime) {
        if (args.length !== 1 || typeof args[0] !== 'string') {
          throw new Error('C / C++ 用例的 args 必须是仅含一个标准输入字符串的数组。')
        }
        stdin = args[0]
      } else {
        const prefix =
          runtime.language === 'python' ? ['-I', '-B', '-S'] : ['--max-old-space-size=64']
        const harness = runtime.language === 'python' ? 'execute.py' : 'execute.cjs'
        command = [...prefix, ...(mode === 'run' ? [filename] : [harness, filename])]
      }
      const { code, stdout, stderr } = await runBoundedProcess({
        executable: SANDBOX_EXEC,
        args: [
          '-f',
          policy,
          '-D',
          'WORKSPACE=' + workspace,
          '-D',
          'EXECUTABLE=' + executable,
          '-D',
          'RUNTIME_LIBRARY=' + ('library' in runtime ? runtime.library : '/dev/null'),
          executable,
          ...command
        ],
        cwd: workspace,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: workspace,
          TMPDIR: workspace,
          OPENSSL_CONF: '/dev/null'
        },
        input: stdin,
        timeout: PROCESS_TIMEOUT_MS,
        maxBytes: MAX_OUTPUT_BYTES,
        signal
      })
      if (code !== 0) throw new Error(stderr.trim().slice(0, 400) || '沙箱中的代码执行失败')
      return 'toolchain' in runtime ? stdout.trimEnd() : jsonValue.parse(JSON.parse(stdout))
    })
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
}
