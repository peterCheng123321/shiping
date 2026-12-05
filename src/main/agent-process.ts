import { spawn } from 'node:child_process'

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
