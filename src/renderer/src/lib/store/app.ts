import { create, type StoreApi } from 'zustand'
import { INITIAL_UPDATE_STATUS, type UpdateStatus } from '../../../../shared/update'
import type { AppMode } from '../../../../shared/api-profile'

interface AppState {
  mainWindowShown: boolean
  ignoreMouse: boolean
  /** 对话模式's page is on screen; the toolbar window shows that mode's buttons */
  inConversationPage: boolean
  /** The mode speech recognition is running for, or null; the toolbar's microphone shows it */
  listening: AppMode | null
  /** Recognition last ended on an error rather than being stopped */
  listenFailed: boolean
}

interface AppStore extends AppState {
  /** The update check and any release found by main. */
  updateStatus: UpdateStatus
  setUpdateStatus: (updateStatus: UpdateStatus) => void
  setIgnoreMouse: (ignore: boolean) => void
  toggleIgnoreMouse: () => void
  /** Adopt what main reports; it sends its whole state, of which these are the fields used here */
  syncAppState: (state: AppState) => void
}

const defaultState: AppState = {
  mainWindowShown: false,
  ignoreMouse: false,
  inConversationPage: false,
  listening: null,
  listenFailed: false
}

export const useAppStore = create<AppStore>()((set) => ({
  ...defaultState,
  updateStatus: INITIAL_UPDATE_STATUS,
  setUpdateStatus: (updateStatus) => {
    set({ updateStatus })
  },
  setIgnoreMouse: (ignore) => {
    set({ ignoreMouse: ignore })
  },
  toggleIgnoreMouse: () => {
    set((state) => ({ ignoreMouse: !state.ignoreMouse }))
  },
  syncAppState: (state) => {
    set({
      mainWindowShown: state.mainWindowShown,
      ignoreMouse: state.ignoreMouse,
      inConversationPage: state.inConversationPage,
      listening: state.listening,
      listenFailed: state.listenFailed
    })
  }
}))

/** Keep mounted views at the last visible snapshot. Commands always read the live source. */
export function createWindowView<T>(source: StoreApi<T>) {
  const view = create<T>(() => source.getState())
  source.subscribe((next) => {
    if (useAppStore.getState().mainWindowShown) view.setState(next, true)
  })
  useAppStore.subscribe((next, previous) => {
    if (next.mainWindowShown && !previous.mainWindowShown) view.setState(source.getState(), true)
  })
  return view
}
