import { useSolutionStore } from '../lib/store/solution'
import { createWindowFrame } from '../lib/window-frame'

// Markdown, math and syntax highlighting reparse the active answer on each commit.
const LONG_ROUND_CHARS = 512
const LONG_ROUND_INTERVAL_MS = 80

/** Keep the desktop answer current even while the user visits settings between rounds. */
export function subscribeToSolution(): () => void {
  const store = useSolutionStore.getState()
  const api = window.api
  let answer = ''
  let reasoning = ''
  let firstAnswer = true
  let firstReasoning = true

  const frame = createWindowFrame(() => {
    if (answer || reasoning) store.appendChunks(answer, reasoning)
    answer = ''
    reasoning = ''
  })

  // Publish the first nonblank text of each kind immediately. A model may
  // stream reasoning for a while before the first word of its actual answer.
  // Batch established long answers, then flush the tail immediately on completion.
  function requestFrame(first: boolean) {
    const { answer, reasoning } = useSolutionStore.getState().currentRound
    const long = answer.length + reasoning.length >= LONG_ROUND_CHARS
    frame.request(first, long ? LONG_ROUND_INTERVAL_MS : 0)
  }
  api.onSolutionChunk((chunk) => {
    if (!chunk) return
    answer += chunk
    const first = firstAnswer && /\S/.test(chunk)
    if (first) firstAnswer = false
    requestFrame(first)
  })
  api.onReasoningChunk((chunk) => {
    if (!chunk) return
    reasoning += chunk
    const first = firstReasoning && /\S/.test(chunk)
    if (first) firstReasoning = false
    requestFrame(first)
  })
  api.onScreenshotsUpdated(store.setRecentScreenshots)
  api.onCaptureFeedback(store.setCapture)
  api.onSolutionClear((prompt) => {
    frame.cancel()
    answer = reasoning = ''
    firstAnswer = firstReasoning = true
    store.clearSolution(prompt)
  })
  api.onReasoningRoundStart((divider, prompt) => {
    frame.flush()
    firstAnswer = firstReasoning = true
    store.startRound(divider, prompt)
  })
  api.onAiLoadingStart(() => store.setIsLoading(true))
  api.onAiLoadingEnd(() => store.setIsLoading(false))
  api.onSolutionDuration(store.setDurationMs)
  api.onSolutionMetrics(store.setMetrics)

  function finish() {
    frame.flush()
    store.setIsLoading(false)
  }
  api.onSolutionComplete(finish)
  api.onSolutionStopped(() => {
    finish()
    if (useSolutionStore.getState().capture?.kind === 'capturing') store.setCapture(null)
  })
  api.onSolutionError((message, followUpId) => {
    finish()
    if (followUpId !== undefined) store.failFollowUp(followUpId, message)
    else store.setErrorMessage(message)
  })

  return () => {
    frame.dispose()
    api.removeSolutionChunkListener()
    api.removeReasoningChunkListener()
    api.removeScreenshotsUpdatedListener()
    api.removeCaptureFeedbackListener()
    api.removeSolutionClearListener()
    api.removeReasoningRoundStartListener()
    api.removeAiLoadingStartListener()
    api.removeAiLoadingEndListener()
    api.removeSolutionDurationListener()
    api.removeSolutionMetricsListener()
    api.removeSolutionCompleteListener()
    api.removeSolutionStoppedListener()
    api.removeSolutionErrorListener()
  }
}
