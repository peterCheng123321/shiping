import { useEffect, useState } from 'react'
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Camera,
  Copy,
  ImagePlus,
  OctagonX,
  Pointer,
  PointerOff
} from 'lucide-react'
import { useSolutionView } from '@/lib/store/solution'
import { useShortcutsStore } from '@/lib/store/shortcuts'
import { useAppStore } from '@/lib/store/app'
import { useSettingsStore } from '@/lib/store/settings'
import { formatDuration } from '@/lib/utils/duration'
import { useElapsed } from '@/lib/use-elapsed'
import ShortcutRenderer from '@/components/ShortcutRenderer'
import { Button } from '@/components/ui/button'
import { FollowUpForm } from './FollowUpForm'

/** Whether the window is up for 框选识别's answer and holds the keyboard; main says when it ends */
function useSnipSession(): boolean {
  const [active, setActive] = useState(false)
  useEffect(() => {
    window.api.onSnipSession(setActive)
    return () => window.api.removeSnipSessionListener()
  }, [])
  return active
}

export function AppStatusBar({ atTop }: { atTop: boolean }) {
  const conversationId = useSolutionView((state) => state.conversationId)
  const hasScreenshots = useSolutionView((state) => state.screenshotTotal > 0)
  const isCapturing = useSolutionView((state) => state.capture?.kind === 'capturing')
  const busy = useSolutionView((state) => state.isLoading || state.capture?.kind === 'capturing')
  const hasOutput = useSolutionView(
    (state) => !!(state.currentRound.answer || state.currentRound.reasoning)
  )
  const canCopy = useSolutionView(
    (state) => !!state.currentRound.answer || state.previousRounds.some((round) => !!round.answer)
  )
  const ignoreMouse = useAppStore((state) => state.ignoreMouse)
  const shortcuts = useShortcutsStore((state) => state.shortcuts)
  const hideShortcutHints = useSettingsStore((state) => state.hideShortcutHints)
  const elapsed = useElapsed()
  const snipSession = useSnipSession()
  const canDismiss = snipSession && hasScreenshots && !busy && !hideShortcutHints
  const MoveIcon = atTop ? ArrowDownToLine : ArrowUpToLine

  useEffect(() => {
    if (!canDismiss) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229
      )
        return
      event.preventDefault()
      void window.api.hideMainWindow()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [canDismiss])

  const captureActions = [
    {
      action: snipSession ? 'snipAppendScreenshot' : 'appendScreenshot',
      label: snipSession ? '框选追加截图' : '追加截图',
      Icon: ImagePlus
    },
    {
      action: snipSession ? 'snipScreenshot' : 'takeScreenshot',
      label: snipSession ? '框选问新题' : '截图问新题',
      Icon: Camera
    }
  ] as const

  return (
    <section aria-label="截图操作栏" className="min-w-0 shrink-0 bg-app-surface">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 bg-app-status px-3 py-1 text-app-status-fg">
        {hasScreenshots && <FollowUpForm key={conversationId} busy={busy} />}
        {busy ? (
          <div className="flex items-center gap-2 text-sm">
            <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
              {isCapturing || !hasOutput ? (
                <span className="size-4 animate-spin rounded-full border-r-2 border-b-2 border-current motion-reduce:animate-none" />
              ) : (
                <span className="size-1.5 rounded-full bg-current" />
              )}
            </span>
            {isCapturing ? '正在截图…' : '正在生成…'}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 gap-1.5 px-2 text-xs"
              onClick={() => void window.api.stopSolutionStream()}
            >
              <OctagonX aria-hidden />
              {isCapturing ? '取消截图' : '停止生成'}
              {!hideShortcutHints && shortcuts.stopSolutionStream.key && (
                <ShortcutRenderer
                  shortcut={shortcuts.stopSolutionStream.key}
                  className="hidden px-1 py-0 text-xs md:inline"
                />
              )}
            </Button>
          </div>
        ) : hasScreenshots ? (
          <div className="flex flex-wrap items-center gap-0.5" role="group" aria-label="截图操作">
            {captureActions.map(({ action, label, Icon }) => (
              <Button
                key={action}
                type="button"
                variant="ghost"
                size="sm"
                aria-label={label}
                className="h-7 cursor-pointer gap-1 px-2 text-xs max-[560px]:has-[>svg]:px-1.5"
                onClick={() => void window.api.triggerAction(action)}
              >
                <Icon aria-hidden />
                {label}
                {!hideShortcutHints && shortcuts[action].key && (
                  <ShortcutRenderer
                    shortcut={shortcuts[action].key}
                    className="hidden border border-app-chip-border bg-app-chip px-1 py-0 text-[10px] text-app-chip-fg min-[850px]:inline"
                  />
                )}
              </Button>
            ))}
            {canCopy && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="复制回答"
                className="h-7 cursor-pointer gap-1 px-2 text-xs max-[560px]:size-7 max-[560px]:has-[>svg]:px-0"
                onClick={() => void window.api.triggerAction('copyAnswer')}
              >
                <Copy aria-hidden />
                <span className="max-[560px]:hidden">复制回答</span>
              </Button>
            )}
          </div>
        ) : null}
        <div className="ml-auto flex items-center gap-2 text-xs max-[560px]:gap-1">
          {elapsed !== null && (
            <span className="whitespace-nowrap tabular-nums">
              {!busy && '用时 '}
              {elapsed < 1000 && !busy ? `${Math.round(elapsed)} ms` : formatDuration(elapsed)}
            </span>
          )}
          {canDismiss && <span className="whitespace-nowrap">Esc 隐藏窗口</span>}
          {ignoreMouse ? (
            <span className="inline-flex items-center gap-1">
              <PointerOff className="size-4" aria-hidden /> 取消鼠标透传
              <ShortcutRenderer
                shortcut={shortcuts.ignoreOrEnableMouse.key}
                className="border border-current bg-transparent px-1 py-0 text-xs"
              />
            </span>
          ) : (
            !hasScreenshots && <Pointer className="size-4" aria-hidden />
          )}
          {hasScreenshots && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 cursor-pointer gap-1 px-1.5 text-xs max-[560px]:has-[>svg]:px-1.5"
              aria-label={atTop ? '下移操作栏' : '上移操作栏'}
              onMouseDown={(event) => {
                if (document.activeElement instanceof HTMLTextAreaElement) event.preventDefault()
              }}
              onClick={() => {
                useSettingsStore
                  .getState()
                  .updateSetting('screenshotBarPosition', atTop ? 'bottom' : 'top')
              }}
            >
              <MoveIcon aria-hidden />
              <span>
                {atTop ? '下移' : '上移'}
                <span className="max-[700px]:hidden">操作栏</span>
              </span>
            </Button>
          )}
          {hasScreenshots && (
            <span role="status" className="sr-only">
              {atTop ? '操作栏在答案上方' : '操作栏在答案下方'}
            </span>
          )}
        </div>
      </div>
    </section>
  )
}
