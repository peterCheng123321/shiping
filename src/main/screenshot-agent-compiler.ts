import { constants } from 'node:fs'
import { access, lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { runBoundedProcess } from './agent-process'

export type AgentCompiler = { compiler: string; linker: string; sdk: string; root: string }

const TOOLCHAIN_ERROR =
  '未找到可用的 Apple C/C++ 工具链。请安装 Xcode 命令行工具（xcode-select --install）。'
const SYSTEM_ENV = { PATH: '/usr/bin:/bin' }
const MAX_PROGRAM_BYTES = 8 * 1024 * 1024

// Compilation has its own policy so the generated executable never inherits fork or write access.
// The compiler and linker may read the staged source but cannot execute or map workspace files.
const COMPILER_POLICY = `
(version 1)
(deny default)
(import "/System/Library/Sandbox/Profiles/dyld-support.sb")
(allow process-fork)
(allow process-exec
  (literal (param "COMPILER"))
  (literal (param "LINKER")))
(allow process-info* (target self))
(allow sysctl-read)
(allow system-mac-syscall (mac-policy-name "vnguard"))
(allow file-read-metadata file-test-existence
  (path-ancestors (param "TOOLCHAIN"))
  (path-ancestors (param "SDK"))
  (path-ancestors (param "WORKSPACE")))
(allow file-read* file-map-executable
  (subpath (param "TOOLCHAIN"))
  (subpath "/System/Library")
  (subpath "/usr/lib")
  (subpath "/usr/share"))
(allow file-read*
  (subpath (param "SDK"))
  (subpath (param "WORKSPACE"))
  (literal "/private/etc/localtime")
  (literal "/dev/null")
  (literal "/dev/random")
  (literal "/dev/urandom"))
(allow file-write* (subpath (param "OUTPUT")))
(allow file-write-data (literal "/dev/null"))
`

/** xcrun discovers the active macOS SDK. Verify the executable targets before trusting them. */
export async function resolveAgentCompiler(signal: AbortSignal): Promise<AgentCompiler> {
  async function find(...args: string[]) {
    const result = await runBoundedProcess({
      executable: '/usr/bin/xcrun',
      args: ['--no-cache', '--sdk', 'macosx', ...args],
      cwd: '/',
      env: SYSTEM_ENV,
      input: '',
      timeout: 4_000,
      maxBytes: 8_192,
      signal
    })
    const path = result.stdout.trim()
    if (result.code !== 0 || !isAbsolute(path)) throw new Error(TOOLCHAIN_ERROR)
    return realpath(path)
  }

  async function verify(path: string) {
    await access(path, constants.X_OK)
    const result = await runBoundedProcess({
      executable: '/usr/bin/codesign',
      args: ['--verify', '--strict', '-R', '=anchor apple', path],
      cwd: '/',
      env: SYSTEM_ENV,
      input: '',
      timeout: 4_000,
      maxBytes: 8_192,
      signal
    })
    if (result.code !== 0) throw new Error(TOOLCHAIN_ERROR)
  }

  try {
    const [compiler, linker, sdk] = await Promise.all([
      find('--find', 'clang'),
      find('--find', 'ld'),
      find('--show-sdk-path')
    ])
    const bin = dirname(compiler)
    const root = dirname(dirname(bin))
    const clt = root === '/Library/Developer/CommandLineTools'
    const xcode = root.endsWith('.xctoolchain') && dirname(root).endsWith('/Developer/Toolchains')
    const sdks = clt
      ? join(root, 'SDKs')
      : join(dirname(dirname(root)), 'Platforms/MacOSX.platform/Developer/SDKs')
    if (
      (!clt && !xcode) ||
      bin !== join(root, 'usr/bin') ||
      basename(compiler) !== 'clang' ||
      linker !== join(bin, 'ld') ||
      dirname(sdk) !== sdks ||
      !/^MacOSX[\d.]*\.sdk$/.test(basename(sdk)) ||
      !(await lstat(sdk)).isDirectory()
    ) {
      throw new Error(TOOLCHAIN_ERROR)
    }
    await Promise.all([verify(compiler), verify(linker)])
    return { compiler, linker, sdk, root }
  } catch {
    signal.throwIfAborted()
    throw new Error(TOOLCHAIN_ERROR)
  }
}

export async function compileAgentProgram({
  workspace,
  toolchain,
  language,
  filename,
  signal
}: {
  workspace: string
  toolchain: AgentCompiler
  language: 'c' | 'cpp'
  filename: string
  signal: AbortSignal
}): Promise<string> {
  signal.throwIfAborted()
  const cpp = language === 'cpp'
  if (filename !== (cpp ? 'solution.cpp' : 'solution.c')) throw new Error('无效的 Agent 源文件名')
  const output = join(workspace, 'output')
  const program = join(output, 'program')
  const policy = join(workspace, 'compiler.sb')
  await Promise.all([
    mkdir(output, { mode: 0o700 }),
    writeFile(policy, COMPILER_POLICY, { mode: 0o600, flag: 'wx' })
  ])
  const { code, stderr } = await runBoundedProcess({
    executable: '/usr/bin/sandbox-exec',
    args: [
      '-f',
      policy,
      '-D',
      `WORKSPACE=${workspace}`,
      '-D',
      `OUTPUT=${output}`,
      '-D',
      `COMPILER=${toolchain.compiler}`,
      '-D',
      `LINKER=${toolchain.linker}`,
      '-D',
      `TOOLCHAIN=${toolchain.root}`,
      '-D',
      `SDK=${toolchain.sdk}`,
      toolchain.compiler,
      ...(cpp ? ['--driver-mode=g++'] : []),
      '-isysroot',
      toolchain.sdk,
      `--ld-path=${toolchain.linker}`,
      cpp ? '-std=c++17' : '-std=c17',
      '-fno-color-diagnostics',
      '-fno-modules',
      '-fno-implicit-modules',
      '-fintegrated-cc1',
      filename,
      '-o',
      program
    ],
    cwd: workspace,
    env: { ...SYSTEM_ENV, HOME: output, TMPDIR: output },
    input: '',
    timeout: 8_000,
    maxBytes: 24 * 1024,
    signal
  })
  if (code !== 0)
    throw new Error(`编译失败${stderr.trim() ? '\n' + stderr.trim().slice(0, 400) : ''}`)
  const built = await lstat(program)
  if (!built.isFile() || built.size > MAX_PROGRAM_BYTES)
    throw new Error('编译产物无效或超过大小限制')
  await access(program, constants.X_OK)
  return program
}
