import { useState, type FormEvent } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

export function FollowUpForm({ busy }: { busy: boolean }) {
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const canSend = !!draft.trim() && !busy && !sending

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSend) return
    const question = draft.trim()
    setSending(true)
    setDraft('')
    setError('')
    try {
      const result = await window.api.sendFollowUpQuestion(question)
      if (!result.success) {
        // The next question may already be in the field when the stream ends.
        setDraft((current) => current || question)
        if (result.error) setError(result.error)
      }
    } catch {
      setDraft((current) => current || question)
      setError('追问未能发送，请重试。')
    } finally {
      setSending(false)
    }
  }

  return (
    <form onSubmit={send} className="min-w-0 flex-1 basis-60 max-[700px]:basis-full">
      <div className="flex items-center gap-1.5 rounded-md border border-app-chip-border bg-app-chip px-1 py-0.5 focus-within:border-current">
        <label htmlFor="follow-up-question" className="shrink-0 pl-1 text-xs font-medium">
          追问
        </label>
        <Textarea
          id="follow-up-question"
          rows={1}
          value={draft}
          placeholder="输入问题，Shift+Enter 换行"
          className="max-h-20 min-h-7 min-w-0 flex-1 resize-none rounded-none border-0 bg-transparent px-1 py-1 text-sm text-app-chip-fg shadow-none placeholder:text-app-muted-fg focus-visible:ring-0 dark:bg-transparent"
          onChange={(event) => {
            setDraft(event.target.value)
            setError('')
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key === 'Escape') {
              event.preventDefault()
              event.currentTarget.blur()
            } else if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.ctrlKey &&
              !event.altKey &&
              !event.metaKey
            ) {
              event.preventDefault()
              if (canSend) event.currentTarget.form?.requestSubmit()
            }
          }}
        />
        <Button type="submit" size="sm" disabled={!canSend} className="h-7 gap-1 px-2 text-xs">
          发送 <CornerDownLeft className="size-3" aria-hidden />
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs">
          {error}
        </p>
      )}
    </form>
  )
}
