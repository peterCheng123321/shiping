/** Token counts reported by the provider. An omitted count differs from a reported zero. */
export interface TokenUsage {
  inputTokens?: number
  cachedInputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
}

export interface RoundMetrics extends TokenUsage {
  status: 'streaming' | 'complete' | 'stopped' | 'error'
  /** From the user's submission to the first nonblank model delta, including reasoning. */
  firstTokenMs?: number
  /** From the same submission to the first nonblank answer delta. */
  firstAnswerMs?: number
  durationMs?: number
  /** Between the first and last nonblank output deltas, excluding the usage trailer. */
  generationMs?: number
  /** Whether any nonblank reasoning was delivered in the measured output stream. */
  reasoningStreamed?: boolean
  /** Only present for a thinking model that also streamed answer text. */
  answerGenerationMs?: number
  /** Base64 characters (one byte each) of all images carried in this request. */
  images?: { count: number; bytes: number }
}

export interface SessionSummary {
  rounds: number
  firstTokenMs?: number
  cachePercent?: number
  cacheReports: number
  outputTokens?: number
  outputReports: number
  outputRate?: number
  rateReports: number
}

/** In-memory comparisons retain numbers only. Never archive prompts, image bytes or answers. */
export interface MeasuredSession {
  id: number
  summary: SessionSummary
  rounds: { number: number; metrics: RoundMetrics }[]
}

export function archiveSession(
  history: MeasuredSession[],
  rounds: (RoundMetrics | undefined)[]
): MeasuredSession[] {
  const measured = rounds.flatMap((metrics, index) =>
    metrics ? [{ number: index + 1, metrics }] : []
  )
  if (!measured.length) return history
  const session = {
    id: (history[0]?.id ?? 0) + 1,
    summary: summarizeRounds(rounds),
    rounds: measured
  }
  return [session, ...history.slice(0, 19)]
}

export function cachePercent(usage: TokenUsage): number | undefined {
  if (!usage.inputTokens || usage.cachedInputTokens === undefined) return undefined
  return (100 * usage.cachedInputTokens) / usage.inputTokens
}

/** Multiple SSE deltas can arrive in one network read. Timing their dispatch measures JS work. */
export const MIN_RATE_WINDOW_MS = 100

function rateSample(metrics: RoundMetrics): { tokens: number; ms: number } | undefined {
  const { outputTokens, generationMs } = metrics
  if (outputTokens === undefined || generationMs === undefined || generationMs < MIN_RATE_WINDOW_MS)
    return undefined
  // The provider may bill thinking that finished before the first visible delta.
  const hidden = metrics.reasoningStreamed === false ? (metrics.reasoningTokens ?? 0) : 0
  return hidden <= outputTokens ? { tokens: outputTokens - hidden, ms: generationMs } : undefined
}

export function tokensPerSecond(metrics: RoundMetrics): number | undefined {
  const sample = rateSample(metrics)
  return sample && (1000 * sample.tokens) / sample.ms
}

export function answerTokensPerSecond(metrics: RoundMetrics): number | undefined {
  if (
    metrics.answerGenerationMs === undefined ||
    metrics.answerGenerationMs < MIN_RATE_WINDOW_MS ||
    metrics.outputTokens === undefined ||
    metrics.reasoningTokens === undefined ||
    metrics.reasoningTokens > metrics.outputTokens
  )
    return undefined
  return (1000 * (metrics.outputTokens - metrics.reasoningTokens)) / metrics.answerGenerationMs
}

/** Compare finished answers. Cache share is weighted by reported input tokens. */
export function summarizeRounds(rounds: (RoundMetrics | undefined)[]): SessionSummary {
  const completed = rounds.filter((round): round is RoundMetrics => round?.status === 'complete')
  let latency = 0
  let firstTokens = 0
  let cached = 0
  let input = 0
  let cacheReports = 0
  let output = 0
  let outputReports = 0
  let timedOutput = 0
  let generationMs = 0
  let rateReports = 0
  for (const round of completed) {
    if (round.firstTokenMs !== undefined) {
      latency += round.firstTokenMs
      firstTokens++
    }
    if (round.inputTokens !== undefined && round.cachedInputTokens !== undefined) {
      input += round.inputTokens
      cached += round.cachedInputTokens
      cacheReports++
    }
    if (round.outputTokens !== undefined) {
      output += round.outputTokens
      outputReports++
      const sample = rateSample(round)
      if (sample) {
        timedOutput += sample.tokens
        generationMs += sample.ms
        rateReports++
      }
    }
  }
  return {
    rounds: completed.length,
    firstTokenMs: firstTokens ? latency / firstTokens : undefined,
    cachePercent: input ? (100 * cached) / input : undefined,
    cacheReports,
    outputTokens: outputReports ? output : undefined,
    outputReports,
    outputRate: generationMs ? (1000 * timedOutput) / generationMs : undefined,
    rateReports
  }
}
