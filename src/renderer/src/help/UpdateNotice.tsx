import { useId } from 'react'
import { Download, ExternalLink, LoaderCircle, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useAppStore } from '@/lib/store/app'
import { useSettingsStore } from '@/lib/store/settings'
import type { AvailableUpdate, UpdateStatus } from '../../../shared/update'

export function UpdateNotice() {
  const id = useId()
  const { check, release } = useAppStore((state) => state.updateStatus)
  const automatic = useSettingsStore((state) => state.autoDownloadUpdates)
  const updateSetting = useSettingsStore((state) => state.updateSetting)
  const checking = check.phase === 'checking'
  const busy =
    checking ||
    release?.phase === 'downloading' ||
    release?.phase === 'downloaded' ||
    release?.phase === 'installing'

  return (
    <section
      aria-labelledby={id}
      className="space-y-3 rounded-lg border border-emerald-600/50 bg-emerald-600/10 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} className="font-semibold">
          软件更新
        </h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void window.api.checkForUpdate()}
        >
          {checking && <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />}
          检查更新
        </Button>
      </div>
      <p role="status" className="text-sm break-words text-gray-700 empty:sr-only">
        {describeCheck(check, release)}
      </p>
      {window.electron.process.platform === 'win32' && (
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <label htmlFor={id + '-automatic'} className="block text-sm font-medium">
              自动下载更新
            </label>
            <p id={id + '-automatic-description'} className="text-xs text-gray-700">
              开启后，新版本会在后台下载。下载完成后，可重启或退出识屏以安装。
            </p>
          </div>
          <Switch
            id={id + '-automatic'}
            aria-describedby={id + '-automatic-description'}
            checked={automatic}
            className="shrink-0"
            onCheckedChange={(enabled) => updateSetting('autoDownloadUpdates', enabled)}
          />
        </div>
      )}
      {release && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h4 className="font-semibold">
              发现新版本 v{release.version}
              <a
                href={release.url}
                target="_blank"
                rel="noreferrer"
                className="ml-2 text-sm font-normal text-blue-600 hover:underline"
              >
                查看更新内容
              </a>
            </h4>
            <p role="status" className="text-sm break-words text-gray-700">
              {describeRelease(release)}
            </p>
            {release.phase === 'downloading' && (
              <div className="flex items-center gap-2 text-xs text-gray-700">
                <progress
                  max={100}
                  value={release.percent}
                  aria-label="更新下载进度"
                  className="w-full min-w-0 max-w-60 accent-emerald-600"
                />
                {release.percent !== undefined && (
                  <span aria-hidden="true">{release.percent}%</span>
                )}
              </div>
            )}
            <p className="text-sm break-words text-amber-900">
              新版本可能改变隐身效果，升级后需要依赖隐身模式时，请先重新实际测试一遍。
            </p>
          </div>
          <UpdateAction update={release} checking={checking} />
        </div>
      )}
    </section>
  )
}

function describeCheck(check: UpdateStatus['check'], release: AvailableUpdate | null): string {
  switch (check.phase) {
    case 'idle':
      return '打开识屏后会自动检查更新。'
    case 'checking':
      return '正在检查更新…'
    case 'complete':
      return release ? '' : '当前已是最新版本。'
    case 'failed':
      return check.message
  }
}

function describeRelease(update: AvailableUpdate): string {
  if (!update.installable) {
    return '到发布页下载 DMG，退出识屏后在「应用程序」里替换旧版。设置和资料会保留。如截图或语音权限需要重新授权，请在 macOS「隐私与安全性」中设置。'
  }
  switch (update.phase) {
    case 'available':
      return '下载完成后可以重启安装。设置和资料会保留。'
    case 'downloading':
      return '正在下载更新…'
    case 'downloaded':
      return update.error ?? '更新已下载。可以立即重启，也会在退出识屏时安装。'
    case 'installing':
      return '正在重启并安装更新…'
    case 'failed':
      return '下载失败。可以重试，或到发布页手动下载安装包。'
  }
}

function UpdateAction({ update, checking }: { update: AvailableUpdate; checking: boolean }) {
  if (!update.installable) {
    return (
      <Button asChild size="sm">
        <a href={update.url} target="_blank" rel="noreferrer">
          <ExternalLink />
          前往下载 DMG
        </a>
      </Button>
    )
  }
  switch (update.phase) {
    case 'available':
      return (
        <Button
          type="button"
          size="sm"
          disabled={checking}
          onClick={() => void window.api.downloadUpdate()}
        >
          <Download />
          下载更新
        </Button>
      )
    case 'downloading':
    case 'installing':
      return null
    case 'downloaded':
      return (
        <Button type="button" size="sm" onClick={() => void window.api.installUpdate()}>
          <RotateCw />
          重启并安装
        </Button>
      )
    case 'failed':
      return (
        <Button
          type="button"
          size="sm"
          disabled={checking}
          onClick={() => void window.api.downloadUpdate()}
        >
          <Download />
          重试下载
        </Button>
      )
  }
}
