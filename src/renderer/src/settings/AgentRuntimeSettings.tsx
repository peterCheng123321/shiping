import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useSettingsStore } from '@/lib/store/settings'
import {
  AGENT_LANGUAGE_LABELS,
  normalizeAgentLanguageSetting
} from '../../../shared/screenshot-agent-runtime'
import { Field } from './components'

type Detection =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'failed' }
  | {
      kind: 'complete'
      runtimes: Awaited<ReturnType<typeof window.api.getScreenshotAgentRuntimes>>
    }

export function AgentRuntimeSettings() {
  const id = useId()
  const language = useSettingsStore((state) => state.screenshotAgentLanguage)
  const updateSetting = useSettingsStore((state) => state.updateSetting)
  const [detection, setDetection] = useState<Detection>({ kind: 'idle' })

  async function detect() {
    if (detection.kind === 'checking') return
    setDetection({ kind: 'checking' })
    try {
      const runtimes = await window.api.getScreenshotAgentRuntimes()
      setDetection({ kind: 'complete', runtimes })
    } catch {
      setDetection({ kind: 'failed' })
    }
  }

  const checking = detection.kind === 'checking'

  return (
    <div className="space-y-3">
      <Field
        label={<label htmlFor={id}>Agent 运行语言</label>}
        note={
          <span id={id + '-note'}>
            自动模式根据题目或提问选择本机可用语言，未指定时优先使用 JavaScript。
            设置从新截图对话开始生效。
          </span>
        }
        noteLayout="stacked"
        className="flex-wrap"
      >
        <Select
          value={language}
          onValueChange={(value) =>
            updateSetting('screenshotAgentLanguage', normalizeAgentLanguageSetting(value))
          }
        >
          <SelectTrigger id={id} aria-describedby={id + '-note'} className="w-44 bg-white">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">自动（默认）</SelectItem>
            {Object.entries(AGENT_LANGUAGE_LABELS).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-disabled={checking}
          aria-controls={id + '-results'}
          className="aria-disabled:opacity-50"
          onClick={detect}
        >
          {checking ? '正在检测…' : '检测运行环境'}
        </Button>

        <div id={id + '-results'} className="space-y-2 text-xs">
          <p role="status" className="not-empty:mt-2">
            {detection.kind === 'failed' && '检测运行环境失败，请重试。'}
            {detection.kind === 'complete' &&
              `检测完成，${detection.runtimes.filter((runtime) => runtime.available).length} 种运行环境可用。`}
          </p>
          {detection.kind === 'complete' && (
            <ul className="space-y-1.5">
              {detection.runtimes.map(({ language, available, detail }) => (
                <li key={language} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{AGENT_LANGUAGE_LABELS[language]}</span>
                  <span className="[overflow-wrap:anywhere]">
                    {available ? '可用' : '不可用'} · {detail}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
