import type { RoundMetrics, TokenUsage } from '../shared/round-metrics'
import type { StreamDelta } from './stream'

/** One monotonic clock per attempt. Only first output milestones and the terminal state need IPC. */
export class RoundMeter {
  private firstAt?: number
  private answerAt?: number
  private lastAt?: number
  private lastAnswerAt?: number
  private sawReasoning = false
  usage: TokenUsage = {}

  constructor(
    private readonly start = performance.now(),
    private readonly images?: RoundMetrics['images']
  ) {}

  observe(chunk: StreamDelta, now = performance.now()): boolean {
    if (!/\S/.test(chunk.delta)) return false
    const first = this.firstAt === undefined
    const firstAnswer = this.answerAt === undefined && chunk.kind === 'text'
    this.firstAt ??= now
    if (firstAnswer) this.answerAt = now
    if (chunk.kind === 'text') this.lastAnswerAt = now
    else this.sawReasoning = true
    this.lastAt = now
    return first || firstAnswer
  }

  snapshot(status: RoundMetrics['status'], now = performance.now()): RoundMetrics {
    return {
      ...this.usage,
      status,
      images: this.images,
      reasoningStreamed: this.sawReasoning,
      firstTokenMs: this.firstAt === undefined ? undefined : this.firstAt - this.start,
      firstAnswerMs: this.answerAt === undefined ? undefined : this.answerAt - this.start,
      durationMs: status === 'streaming' ? undefined : now - this.start,
      answerGenerationMs:
        this.sawReasoning && this.lastAnswerAt !== undefined && this.answerAt !== undefined
          ? this.lastAnswerAt - this.answerAt
          : undefined,
      generationMs:
        this.lastAt !== undefined && this.firstAt !== undefined
          ? this.lastAt - this.firstAt
          : undefined
    }
  }
}
