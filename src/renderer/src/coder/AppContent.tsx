import { useLayoutEffect, useRef, type ReactNode, type Ref } from 'react'
import {
  Brain,
  Camera,
  ChevronDown,
  SquareDashedMousePointer,
  TriangleAlert,
  X
} from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useSettingsStore } from '@/lib/store/settings'
import { useShortcutsStore } from '@/lib/store/shortcuts'
import { useSolutionStore, useSolutionView } from '@/lib/store/solution'
import { usePanelPaging } from '@/lib/use-panel-paging'
import { cn } from '@/lib/utils'
import MarkdownRenderer from '@/components/MarkdownRenderer'
import ShortcutRenderer from '@/components/ShortcutRenderer'
import { ScrollPanel } from '@/components/ScrollPanel'
import { Screenshots } from './Screenshots'
import { RoundPerformance } from '@/components/RoundPerformance'

const captureChoices = [
  { action: 'takeScreenshot', label: '截取屏幕', variant: 'default', Icon: Camera },
  {
    action: 'snipScreenshot',
    label: '框选识别',
    variant: 'secondary',
    Icon: SquareDashedMousePointer
  }
] as const

export function AppContent() {
  const capture = useSolutionView((state) => state.capture)
  const screenshots = useSolutionView((state) => state.recentScreenshots)
  const screenshotTotal = useSolutionView((state) => state.screenshotTotal)
  const errorMessage = useSolutionView((state) => state.errorMessage)
  const errorTitle = useSolutionView((state) => state.errorTitle)
  const setErrorMessage = useSolutionView((state) => state.setErrorMessage)
  const conversationId = useSolutionView((state) => state.conversationId)
  const roundCount = useSolutionView((state) => state.previousRounds.length + 1)
  const screenshotDisplay = useSettingsStore((state) => state.screenshotDisplay)

  // The panel's viewport: the element that actually scrolls
  const scrollRef = useRef<HTMLDivElement>(null)
  const newestRound = useRef<HTMLElement>(null)
  const previous = useRef({ conversationId, roundCount })
  usePanelPaging(scrollRef)

  useLayoutEffect(() => {
    const last = previous.current
    previous.current = { conversationId, roundCount }
    const panel = scrollRef.current
    if (!panel) return
    if (conversationId !== last.conversationId) {
      panel.scrollTop = 0
      return
    }
    const round = newestRound.current
    if (!round || roundCount <= last.roundCount) return
    // Leave short exchanges together. Only start a fresh page if the first
    // lines of the new answer would otherwise land at or below the fold.
    const room = panel.getBoundingClientRect().bottom - round.getBoundingClientRect().top
    if (room >= Math.min(120, panel.clientHeight / 2)) return
    round.dataset.startsPage = ''
    round.scrollIntoView({ block: 'start', behavior: 'instant' })
    return () => {
      delete round.dataset.startsPage
    }
  }, [conversationId, roundCount])

  return (
    <ScrollPanel id="app-content" viewportRef={scrollRef} contentClassName="px-6 py-4">
      {errorMessage && (
        <FailureNotice
          title={errorTitle}
          message={errorMessage}
          onClose={() => setErrorMessage(null)}
        />
      )}

      {/* Screenshots, rendered as the `screenshotDisplay` setting asks */}
      {screenshots.length === 0 ? (
        !capture && <CaptureButton />
      ) : (
        <Screenshots
          screenshots={screenshots}
          total={Math.max(screenshotTotal, screenshots.length)}
          display={screenshotDisplay}
        />
      )}

      {Array.from({ length: roundCount }, (_, index) => {
        const current = index === roundCount - 1
        return (
          <AnswerRound
            key={index}
            index={index}
            current={current}
            ref={current ? newestRound : undefined}
          />
        )
      })}
      {capture?.kind === 'failed' && (
        <FailureNotice
          title="截图失败"
          message={capture.message}
          reveal
          onClose={() => useSolutionStore.getState().setCapture(null)}
        >
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void window.api.triggerAction(capture.action)}
          >
            重新截图
          </Button>
          {capture.permissionSettings && (
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                if (!(await window.api.openScreenRecordingSettings())) {
                  toast.error('未能打开系统设置，请按提示手动打开。')
                }
              }}
            >
              打开屏幕录制设置
            </Button>
          )}
        </FailureNotice>
      )}
    </ScrollPanel>
  )
}

function FailureNotice({
  title,
  message,
  children,
  reveal = false,
  onClose
}: {
  title: string
  message: string
  children?: ReactNode
  reveal?: boolean
  onClose?: () => void
}) {
  const notice = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!reveal || !notice.current) return
    // Returning from settings remounts the scroll panel at the top of its history.
    // Put the question in view as well, unless it is longer than the viewport.
    notice.current.closest('section')?.scrollIntoView({ block: 'start', behavior: 'instant' })
    notice.current.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  }, [reveal, message])
  return (
    <div
      ref={notice}
      className="mb-4 scroll-mb-12 scroll-mt-2 flex items-start gap-2.5 rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-app-panel-fg"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-red-400" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div role={reveal ? 'alert' : undefined}>
          <p className="text-sm font-semibold">{title}</p>
          <p className="mt-0.5 break-words text-sm">{message}</p>
        </div>
        {children && <div className="mt-2 flex flex-wrap gap-2">{children}</div>}
      </div>
      {onClose && (
        <button type="button" aria-label="关闭提示" onClick={onClose}>
          <X className="size-4" />
        </button>
      )}
    </div>
  )
}

function AnswerRound({
  index,
  current,
  ref
}: {
  index: number
  current: boolean
  ref?: Ref<HTMLElement>
}) {
  // A completed round keeps the same object and key when the next one opens.
  // Its Markdown and code highlighting stay mounted as later tokens arrive.
  const round = useSolutionView((state) => state.previousRounds[index] ?? state.currentRound)
  const previous = useSolutionView((state) => state.previousRounds[index - 1]?.metrics)
  const live = useSolutionView((state) => current && state.isLoading)
  const pinnedOpen = useSolutionView((state) => state.roundOpen[index])
  const canRetry = useSolutionView((state) => current && state.capture?.kind !== 'capturing')
  const prompt = round.prompt
  const streaming = live && !round.answer
  const open = pinnedOpen ?? streaming
  return (
    <section
      ref={ref}
      className={index > 0 ? 'scroll-mt-2 data-[starts-page]:min-h-[calc(100cqh-2rem)]' : undefined}
    >
      {round.divider && <hr className="my-4 border-app-border" />}
      {prompt && (
        <p className="mb-3 break-words whitespace-pre-wrap text-sm text-app-panel-fg">
          <span className="mr-2 font-semibold">
            {prompt.kind === 'followUp' ? '追问' : '截图提问'}
          </span>
          {prompt.question}
        </p>
      )}
      {prompt?.kind === 'followUp' && prompt.error && (
        <FailureNotice title="追问失败" message={prompt.error} reveal={current}>
          {canRetry && (
            <>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void window.api.retryFollowUp(prompt.id)}
              >
                重试这条追问
              </Button>
              <Button size="sm" variant="ghost" asChild>
                <Link
                  to="/settings?tab=ai"
                  onClick={() => {
                    const settings = useSettingsStore.getState()
                    settings.setActiveProfile(settings.screenshotProfileId)
                  }}
                >
                  去设置
                </Link>
              </Button>
            </>
          )}
        </FailureNotice>
      )}
      {round.reasoning && (
        <ReasoningBlock
          text={round.reasoning}
          label={index === 0 ? '思考过程' : `思考过程 · ${index + 1}`}
          open={open}
          streaming={streaming}
          onToggle={() => useSolutionStore.getState().setRoundOpen(index, !open)}
        />
      )}
      {round.answer && <MarkdownRenderer>{round.answer}</MarkdownRenderer>}
      {round.metrics && (
        <RoundPerformance
          metrics={round.metrics}
          previous={previous}
          mode="screenshot"
          latest={current}
        />
      )}
    </section>
  )
}

/** While reasoning streams, the box holds its latest three lines. */
function ReasoningBlock({
  text,
  label,
  open,
  streaming,
  onToggle
}: {
  text: string
  label: string
  open: boolean
  streaming: boolean
  onToggle: () => void
}) {
  return (
    <div className="mb-4 rounded-lg border border-app-border">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full cursor-pointer items-center gap-1.5 px-3 py-1.5 text-xs text-app-muted-fg select-none"
      >
        <Brain className="size-3.5" />
        <span>{label}</span>
        <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div
          className={cn(
            'px-3 pb-2 text-xs break-words opacity-80',
            // Fixed height while reasoning streams: three lines plus the bottom
            // padding, so no line is cut in half. A bounded scroll once done
            streaming
              ? 'flex h-[calc(3lh+0.5rem)] flex-col justify-end overflow-hidden'
              : 'max-h-64 overflow-y-auto'
          )}
        >
          <MarkdownRenderer compact>{text}</MarkdownRenderer>
        </div>
      )}
    </div>
  )
}

function CaptureButton() {
  const shortcuts = useShortcutsStore((state) => state.shortcuts)
  const hideShortcutHints = useSettingsStore((state) => state.hideShortcutHints)
  const configured = useSettingsStore((state) => state.hasConfiguredApi)
  if (!configured) return null
  return (
    <div className="flex min-h-[calc(100cqh-2rem)] flex-wrap items-center justify-center gap-3 select-none">
      {captureChoices.map(({ action, label, variant, Icon }) => (
        <div key={action} className="flex flex-col items-center gap-2">
          <Button
            type="button"
            size="lg"
            variant={variant}
            className="cursor-pointer text-base"
            onClick={() => void window.api.triggerAction(action)}
          >
            <Icon aria-hidden />
            {label}
          </Button>
          {!hideShortcutHints && shortcuts[action].key && (
            <ShortcutRenderer
              shortcut={shortcuts[action].key}
              className="border border-app-chip-border bg-app-chip px-1.5 py-0.5 text-xs text-app-chip-fg hover:bg-app-chip"
            />
          )}
        </div>
      ))}
    </div>
  )
}
