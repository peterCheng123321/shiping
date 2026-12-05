import { memo, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useSolutionView } from '@/lib/store/solution'
import { useConversationView } from '@/lib/store/conversation'
import {
  MIN_RATE_WINDOW_MS,
  answerTokensPerSecond,
  cachePercent,
  summarizeRounds,
  tokensPerSecond,
  type MeasuredSession,
  type RoundMetrics,
  type SessionSummary
} from '../../../shared/round-metrics'
import type { AppMode } from '../../../shared/api-profile'

const number = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 1 })
const time = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${number(ms / 1000)} s`)
const percent = (n: number) => `${number(n)}%`
const points = (n: number) => `${number(n)} 个百分点`
const tokens = (n: number) => `${number(n)} token`
const speed = (n: number) => `${number(n)} tok/s`
function showRate(rate: number | undefined, span: number | undefined) {
  if (rate !== undefined) return speed(rate)
  return span !== undefined && span < MIN_RATE_WINDOW_MS ? '片段间隔过短' : '—'
}
const bytes = (n: number) =>
  n < 1024 * 1024 ? `${number(n / 1024)} KiB` : `${number(n / 1024 / 1024)} MiB`

function difference(
  value: number | undefined,
  previous: number | undefined,
  format: (n: number) => string
) {
  if (value === undefined || previous === undefined) return '—'
  const delta = value - previous
  const magnitude = format(Math.abs(delta))
  return magnitude === format(0) ? '持平' : `${delta < 0 ? '−' : '+'}${magnitude}`
}

function covered(value: string, reports: number, rounds: number) {
  return reports && reports < rounds ? `${value}（${reports}/${rounds} 轮）` : value
}

function SessionTable({
  current,
  history
}: {
  current: SessionSummary
  history: MeasuredSession[]
}) {
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const selected = history.find((entry) => entry.id === selectedId)
  const comparison = selected ?? history[0]
  const summaryCells = (s: SessionSummary) => (
    <>
      <td>{s.rounds}</td>
      <td>{s.firstTokenMs === undefined ? '—' : time(s.firstTokenMs)}</td>
      <td>
        {covered(
          s.cachePercent === undefined
            ? s.cacheReports
              ? '—'
              : '未上报'
            : percent(s.cachePercent),
          s.cacheReports,
          s.rounds
        )}
      </td>
      <td>
        {covered(
          s.outputTokens === undefined ? '未上报' : tokens(s.outputTokens),
          s.outputReports,
          s.rounds
        )}
      </td>
      <td>
        {covered(s.outputRate === undefined ? '—' : speed(s.outputRate), s.rateReports, s.rounds)}
      </td>
    </>
  )
  return (
    <>
      <div className="mt-3 max-h-52 overflow-auto">
        <table className="w-full text-left tabular-nums">
          <caption className="mb-1 text-left font-medium">会话对比 · 已完成回答</caption>
          <thead>
            <tr>
              {['会话', '轮数', '平均首输出', '缓存命中', '总输出', '输出速度'].map((label) => (
                <th scope="col" key={label} className="pr-2 font-normal">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row" className="pr-2 font-normal">
                本次
              </th>
              {summaryCells(current)}
            </tr>
            {comparison && current.rounds > 0 && comparison.summary.rounds > 0 && (
              <tr>
                <th scope="row" className="pr-2 font-normal">
                  本次较 #{comparison.id}
                </th>
                <td>{difference(current.rounds, comparison.summary.rounds, number)}</td>
                <td>{difference(current.firstTokenMs, comparison.summary.firstTokenMs, time)}</td>
                <td>{difference(current.cachePercent, comparison.summary.cachePercent, points)}</td>
                <td title="两次会话都完整上报用量时，显示总输出的差值">
                  {current.outputReports === current.rounds &&
                  comparison.summary.outputReports === comparison.summary.rounds
                    ? difference(current.outputTokens, comparison.summary.outputTokens, tokens)
                    : '—'}
                </td>
                <td>{difference(current.outputRate, comparison.summary.outputRate, speed)}</td>
              </tr>
            )}
            {history.map((entry, index) => (
              <tr key={entry.id}>
                <th scope="row" className="pr-2 font-normal">
                  <button
                    type="button"
                    aria-expanded={selectedId === entry.id}
                    className="cursor-pointer underline decoration-dotted underline-offset-2"
                    onClick={() => setSelectedId(selectedId === entry.id ? null : entry.id)}
                  >
                    {index === 0 ? '上次' : '会话'} #{entry.id}
                  </button>
                </th>
                {summaryCells(entry.summary)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {selected && (
        <div className="mt-2 max-h-52 overflow-auto">
          <table className="w-full text-left tabular-nums">
            <caption className="mb-1 text-left">会话 #{selected.id} · 逐轮记录</caption>
            <thead>
              <tr>
                {['轮次', '首输出', '正文首字', '缓存命中', '输出', '速度'].map((label) => (
                  <th scope="col" key={label} className="pr-2 font-normal">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {selected.rounds.map(({ number: round, metrics }) => {
                const hit = cachePercent(metrics)
                const rate = tokensPerSecond(metrics)
                return (
                  <tr key={round}>
                    <th scope="row" className="font-normal">
                      {round}
                      {metrics.status === 'error'
                        ? ' · 失败'
                        : metrics.status === 'stopped'
                          ? ' · 停止'
                          : ''}
                    </th>
                    <td>{metrics.firstTokenMs === undefined ? '—' : time(metrics.firstTokenMs)}</td>
                    <td>
                      {metrics.firstAnswerMs === undefined ? '—' : time(metrics.firstAnswerMs)}
                    </td>
                    <td>{hit === undefined ? '—' : percent(hit)}</td>
                    <td>
                      {metrics.outputTokens === undefined ? '—' : tokens(metrics.outputTokens)}
                    </td>
                    <td>{rate === undefined ? '—' : speed(rate)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

function ScreenshotSessions() {
  const history = useSolutionView((s) => s.metricHistory)
  const rounds = useSolutionView((s) => s.previousRounds)
  const current = useSolutionView((s) => s.currentRound.metrics)
  const summary = useMemo(
    () => summarizeRounds([...rounds.map((r) => r.metrics), current]),
    [rounds, current]
  )
  return <SessionTable current={summary} history={history} />
}

export function HintSessions() {
  const history = useConversationView((s) => s.metricHistory)
  const rounds = useConversationView(useShallow((s) => s.hints.map((card) => card.metrics)))
  const summary = useMemo(() => summarizeRounds(rounds), [rounds])
  return <SessionTable current={summary} history={history} />
}

/** Mounted under its own answer. The session rollup only subscribes while the details are open. */
export const RoundPerformance = memo(function RoundPerformance({
  metrics,
  previous,
  mode,
  latest
}: {
  metrics: RoundMetrics
  previous?: RoundMetrics
  mode: AppMode
  latest: boolean
}) {
  const [open, setOpen] = useState(false)
  const hit = cachePercent(metrics)
  const priorHit = previous && cachePercent(previous)
  const rate = tokensPerSecond(metrics)
  const priorRate = previous && tokensPerSecond(previous)
  const answerRate = answerTokensPerSecond(metrics)
  const pending = metrics.status === 'streaming'
  const missing = pending ? '等待上报' : '未上报'
  const row = (label: string, value: string, relative: string) => (
    <tr>
      <th scope="row" className="pr-3 font-normal">
        {label}
      </th>
      <td className="pr-3">{value}</td>
      {previous && <td>{relative}</td>}
    </tr>
  )
  return (
    <details
      className="my-2 text-xs text-app-panel-fg"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="w-fit cursor-pointer select-none py-1 tabular-nums">
        {metrics.firstTokenMs === undefined ? '本轮性能' : `首输出 ${time(metrics.firstTokenMs)}`}
        {!pending &&
          ` · 缓存 ${hit === undefined ? (metrics.cachedInputTokens === undefined ? '未上报' : tokens(metrics.cachedInputTokens)) : percent(hit)}`}
        {metrics.outputTokens !== undefined && ` · 输出 ${tokens(metrics.outputTokens)}`}
        {metrics.status === 'stopped' && ' · 已停止'}
        {metrics.status === 'error' && ' · 已失败'}
      </summary>
      {open && (
        <div className="mt-1 overflow-x-auto rounded-md border border-app-border p-2.5">
          <table className="w-full text-left tabular-nums">
            <thead>
              <tr>
                <th scope="col">指标</th>
                <th scope="col">本轮</th>
                {previous && <th scope="col">较上一轮</th>}
              </tr>
            </thead>
            <tbody>
              {row(
                '首输出（含思考）',
                metrics.firstTokenMs === undefined ? '—' : time(metrics.firstTokenMs),
                difference(metrics.firstTokenMs, previous?.firstTokenMs, time)
              )}
              {row(
                '正文首字',
                metrics.firstAnswerMs === undefined ? '—' : time(metrics.firstAnswerMs),
                difference(metrics.firstAnswerMs, previous?.firstAnswerMs, time)
              )}
              {row(
                '缓存命中 / 输入',
                `${metrics.cachedInputTokens === undefined ? missing : number(metrics.cachedInputTokens)} / ${metrics.inputTokens === undefined ? missing : tokens(metrics.inputTokens)}`,
                difference(hit, priorHit, points)
              )}
              {row(
                '输出用量',
                metrics.outputTokens === undefined ? missing : tokens(metrics.outputTokens),
                difference(metrics.outputTokens, previous?.outputTokens, tokens)
              )}
              {row(
                '输出速度',
                showRate(rate, pending ? undefined : metrics.generationMs),
                difference(rate, priorRate, speed)
              )}
              {metrics.answerGenerationMs !== undefined &&
                row(
                  '仅正文速度',
                  showRate(answerRate, pending ? undefined : metrics.answerGenerationMs),
                  difference(answerRate, previous && answerTokensPerSecond(previous), speed)
                )}
              {row(
                '总耗时',
                metrics.durationMs === undefined ? '—' : time(metrics.durationMs),
                difference(metrics.durationMs, previous?.durationMs, time)
              )}
              {metrics.images &&
                row(
                  '随请求发送的图片',
                  `${metrics.images.count} 张 · ${bytes(metrics.images.bytes)}`,
                  difference(metrics.images.bytes, previous?.images?.bytes, bytes)
                )}
            </tbody>
          </table>
          <p className="mt-2">
            首输出从提交计到收到第一段有效内容。首末片段相隔至少 {MIN_RATE_WINDOW_MS} ms
            时估算输出速度，扣除服务商上报的隐藏思考 token。
          </p>
          {latest && (mode === 'screenshot' ? <ScreenshotSessions /> : <HintSessions />)}
        </div>
      )}
    </details>
  )
})
