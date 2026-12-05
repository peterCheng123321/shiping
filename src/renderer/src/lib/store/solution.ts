import { create } from 'zustand'
import { createWindowView } from './app'
import {
  archiveSession,
  type RoundMetrics,
  type MeasuredSession
} from '../../../../shared/round-metrics'
import type {
  CaptureFeedback,
  FollowUp,
  RoundQuestion,
  ScreenshotQuestion
} from '../../../../shared/screenshot'

interface SolutionRound {
  metrics?: RoundMetrics
  answer: string
  reasoning: string
  divider: boolean
  prompt?: ScreenshotQuestion | (FollowUp & { error?: string })
}

const emptyRound: SolutionRound = { answer: '', reasoning: '', divider: false }

/** The error banner's headings: an AI request failed, or 截图模式's 语音转录 did */
export const AI_ERROR_TITLE = 'API 调用失败'
export const VOICE_ERROR_TITLE = '语音转录失败'

interface SolutionState {
  /** A draft follow-up belongs to this screenshot conversation, including across appended images. */
  conversationId: number
  metricHistory: MeasuredSession[]
  isLoading: boolean
  capture: CaptureFeedback | null
  previousRounds: SolutionRound[]
  currentRound: SolutionRound
  /** Absent until the user explicitly opens or closes this round's reasoning. */
  roundOpen: Partial<Record<number, boolean>>
  recentScreenshots: string[]
  /** Every screenshot sent to the AI, including those beyond the last five previews. */
  screenshotTotal: number
  errorMessage: string | null
  errorTitle: string
  durationMs: number | null
}

interface SolutionStore extends SolutionState {
  setMetrics: (metrics: RoundMetrics) => void
  setIsLoading: (isLoading: boolean) => void
  appendChunks: (answer: string, reasoning: string) => void
  startRound: (divider: boolean, prompt?: RoundQuestion) => void
  failFollowUp: (id: number, message: string) => void
  setCapture: (capture: CaptureFeedback | null) => void
  setRoundOpen: (index: number, open: boolean) => void
  setRecentScreenshots: (screenshots: string[], total: number) => void
  setErrorMessage: (message: string | null, title?: string) => void
  setDurationMs: (ms: number | null) => void
  clearSolution: (prompt?: ScreenshotQuestion) => void
}

const defaultState: SolutionState = {
  conversationId: 0,
  metricHistory: [],
  isLoading: false,
  capture: null,
  previousRounds: [],
  currentRound: emptyRound,
  roundOpen: {},
  recentScreenshots: [],
  screenshotTotal: 0,
  errorMessage: null,
  errorTitle: AI_ERROR_TITLE,
  durationMs: null
}

export const useSolutionStore = create<SolutionStore>()((set) => ({
  ...defaultState,
  setMetrics: (metrics) =>
    set(({ currentRound }) => ({ currentRound: { ...currentRound, metrics } })),
  setIsLoading: (isLoading) =>
    set((state) => {
      if (isLoading)
        return { isLoading, capture: null, errorMessage: null, errorTitle: AI_ERROR_TITLE }
      return state.isLoading ? { isLoading } : state
    }),
  appendChunks: (answer, reasoning) =>
    set(({ currentRound }) => ({
      currentRound: {
        ...currentRound,
        answer: currentRound.answer + answer,
        reasoning: currentRound.reasoning + reasoning
      }
    })),
  startRound: (divider, prompt) =>
    set(({ previousRounds, currentRound }) => ({
      previousRounds:
        prompt?.kind === 'followUp' &&
        currentRound.prompt?.kind === 'followUp' &&
        prompt.id === currentRound.prompt.id
          ? previousRounds
          : [...previousRounds, currentRound],
      currentRound: { ...emptyRound, divider, prompt }
    })),
  failFollowUp: (id, message) =>
    set((state) =>
      state.currentRound.prompt?.kind === 'followUp' && state.currentRound.prompt.id === id
        ? {
            currentRound: {
              ...state.currentRound,
              prompt: { ...state.currentRound.prompt, error: message }
            }
          }
        : state
    ),
  setCapture: (capture) =>
    set(
      capture?.kind === 'capturing' ? { capture, isLoading: false, durationMs: null } : { capture }
    ),
  setRoundOpen: (index, open) =>
    set(({ roundOpen }) => ({ roundOpen: { ...roundOpen, [index]: open } })),
  setRecentScreenshots: (screenshots, total) =>
    set({ recentScreenshots: screenshots, screenshotTotal: total }),
  setErrorMessage: (message, title = AI_ERROR_TITLE) =>
    set({ errorMessage: message, errorTitle: title }),
  setDurationMs: (ms) => set({ durationMs: ms }),
  clearSolution: (prompt) =>
    set((state) => {
      return {
        ...defaultState,
        conversationId: state.conversationId + 1,
        metricHistory: archiveSession(state.metricHistory, [
          ...state.previousRounds.map((round) => round.metrics),
          state.currentRound.metrics
        ]),
        currentRound: prompt ? { ...emptyRound, prompt } : emptyRound
      }
    })
}))

export const useSolutionView = createWindowView(useSolutionStore)
