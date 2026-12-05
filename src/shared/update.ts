/** A release newer than the running app, as main found it */
export interface AvailableUpdate {
  version: string
  /** Its release page: the notes, and on macOS the download */
  url: string
  /** Windows downloads and installs it in place; macOS can only point to the page */
  installable: boolean
  phase: 'available' | 'downloading' | 'downloaded' | 'installing' | 'failed'
  /** 0–100 while downloading */
  percent?: number
  /** A recoverable download or installation failure */
  error?: string
}

export type UpdateCheck =
  | { phase: 'idle' | 'checking' | 'complete' }
  | { phase: 'failed'; message: string }

export interface UpdateStatus {
  check: UpdateCheck
  release: AvailableUpdate | null
}

export const INITIAL_UPDATE_STATUS: UpdateStatus = { check: { phase: 'idle' }, release: null }
