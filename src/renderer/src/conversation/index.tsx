import { useEffect } from 'react'
import { createWindowFrame } from '../lib/window-frame'
import { toast } from 'sonner'
import { useSettingsStore } from '@/lib/store/settings'
import { useTranscriptionStore } from '@/lib/store/transcription'
import { useConversationStore } from '@/lib/store/conversation'
import { stopAudioCapture } from '@/lib/audio-capture'
import { useModePage } from '@/lib/use-mode-page'
import { AppHeader } from '@/coder/AppHeader'
import { PrerequisitesChecker } from '@/coder/PrerequisitesChecker'
import { TranscriptPanel } from './TranscriptPanel'
import { HintPanel } from './HintPanel'
import { ConversationStatusBar } from './ConversationStatusBar'
import { setListening, toggleHintMode } from './listening'

/**
 * 对话模式: what the other side says on the left, the hints for it on the right.
 * The conversation itself lives in main (see main conversation.ts); this page
 * shows a copy of it.
 */
export default function ConversationPage() {
  const transcriptHidden = useSettingsStore((state) => state.conversationTranscriptHidden)

  useModePage('conversation')
  useConversationEvents()

  return (
    <div className="conversation-page flex h-screen flex-col">
      <AppHeader mode="conversation" />
      <div className="flex min-h-0 flex-1 max-[560px]:flex-col">
        {!transcriptHidden && <TranscriptPanel />}
        <HintPanel />
      </div>
      <ConversationStatusBar />
      <PrerequisitesChecker mode="conversation" />
    </div>
  )
}

function useConversationEvents() {
  useEffect(() => {
    const store = useConversationStore.getState()
    const pendingChunks = new Map<number, string>()
    const frame = createWindowFrame(() => {
      if (pendingChunks.size) store.appendHintText(pendingChunks)
      pendingChunks.clear()
    })

    // Main may have moved on while this page was away (the settings, say)
    window.api.getConversationSnapshot().then((snapshot) => {
      store.applySnapshot(snapshot)
      const transcription = useTranscriptionStore.getState()
      // Recognition ended while no page was here to hear about it
      if (transcription.isTranscribing && !snapshot.listening) {
        stopAudioCapture()
        transcription.setIsTranscribing(false)
      }
    })

    window.api.onConversationUtterance((utterance) => store.upsertUtterance(utterance))
    window.api.onConversationUtteranceRemoved((id) => store.removeUtterance(id))
    window.api.onConversationHint((card) => {
      // Main's copy already holds every chunk sent before it
      pendingChunks.delete(card.id)
      store.upsertHint(card)
    })
    window.api.onConversationHintRemoved((id) => {
      pendingChunks.delete(id)
      store.removeHint(id)
    })
    window.api.onConversationHintChunk((id, chunk) => {
      pendingChunks.set(id, (pendingChunks.get(id) ?? '') + chunk)
      frame.request()
    })
    window.api.onConversationCleared((metricHistory) => {
      frame.cancel()
      pendingChunks.clear()
      store.clear(metricHistory)
    })
    window.api.onConversationNotice((message) => toast(message, { duration: 2500 }))
    window.api.onToggleHintMode(toggleHintMode)

    return () => {
      frame.dispose()
      window.api.removeConversationListeners()
    }
  }, [])

  useEffect(() => {
    const transcription = useTranscriptionStore.getState()
    window.api.onToggleTranscription(setListening)
    window.api.onTranscriptionError((message) => {
      useConversationStore.getState().setErrorMessage(message)
      stopAudioCapture()
      transcription.setIsTranscribing(false)
    })
    return () => {
      window.api.removeToggleTranscriptionListener()
      window.api.removeTranscriptionErrorListener()
    }
  }, [])
}
