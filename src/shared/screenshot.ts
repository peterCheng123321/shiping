import type { ToolbarActionName } from './toolbar'

export type ScreenshotAction = Extract<
  ToolbarActionName,
  'takeScreenshot' | 'appendScreenshot' | 'snipScreenshot' | 'snipAppendScreenshot'
>

export type CaptureFeedback =
  | { kind: 'capturing' }
  | { kind: 'failed'; action: ScreenshotAction; message: string; permissionSettings: boolean }

/** Retries keep the same question and desktop round, even after a visit to settings. */
export interface FollowUp {
  kind: 'followUp'
  id: number
  question: string
}

export interface ScreenshotQuestion {
  kind: 'screenshot'
  question: string
}

export type RoundQuestion = ScreenshotQuestion | FollowUp
