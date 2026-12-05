import { useState } from 'react'
import { ChevronDown, Settings2 } from 'lucide-react'
import { useNavigate } from 'react-router'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { usePlatformModels } from '@/lib/platform-models'
import { useSettingsStore, type ApiProfile, type AppMode } from '@/lib/store/settings'
import { MODE_NAMES } from '@/lib/use-mode-page'
import { ModelChoices } from '@/settings/SelectModel'

export function QuickModelPicker({ mode, scene }: { mode: AppMode; scene?: string }) {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const profiles = useSettingsStore((s) => s.apiProfiles)
  const id = useSettingsStore((s) =>
    mode === 'screenshot' ? s.screenshotProfileId : s.conversationProfileId
  )
  const shared = useSettingsStore((s) => s.screenshotProfileId === s.conversationProfileId)
  const selected = profiles.find((p) => p.id === id)
  const edit = () => {
    if (selected) useSettingsStore.getState().setActiveProfile(selected.id)
    setOpen(false)
    navigate('/settings?tab=ai')
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`选择模型，当前${selected?.model || '未设置'}`}
          className="ml-auto flex h-7 min-w-7 max-w-64 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-[var(--app-hover-bg)] [-webkit-app-region:no-drag]"
        >
          {scene && <span className="truncate opacity-60 max-[640px]:hidden">{scene} ·</span>}
          <span className="truncate">{selected?.model || '选择模型'}</span>
          <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={`${MODE_NAMES[mode]}的模型和 API`}
        align="end"
        collisionPadding={8}
        className="flex max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-16px)] flex-col p-0"
      >
        {selected && (
          <QuickModelChoices
            key={selected.id}
            mode={mode}
            profile={selected}
            onPick={() => setOpen(false)}
          />
        )}
        <div className="shrink-0 space-y-2 border-t px-3 py-2">
          <div className="flex items-center gap-2">
            {profiles.length > 1 ? (
              <Select
                value={id}
                onValueChange={(next) => useSettingsStore.getState().setModeProfile(mode, next)}
              >
                <SelectTrigger
                  aria-label={`${MODE_NAMES[mode]}的 API 配置`}
                  size="sm"
                  className="min-w-0 flex-1 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {profiles.map((p) => (
                    <SelectItem
                      key={p.id}
                      value={p.id}
                      disabled={mode === 'screenshot' && p.vision === false}
                    >
                      {p.name || '未命名配置'} · {p.model || '未选模型'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {selected?.name}
              </span>
            )}
            <button
              type="button"
              onClick={edit}
              className="flex shrink-0 items-center gap-1 rounded px-1 py-1 text-xs hover:underline"
            >
              <Settings2 className="size-3.5" />
              配置 API
            </button>
          </div>
          {shared && (
            <p className="text-xs text-muted-foreground">
              两个模式共用此配置，换模型时会为{MODE_NAMES[mode]}单独保存。
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** Mount the catalog only while the chooser is open. */
function QuickModelChoices({
  mode,
  profile,
  onPick
}: {
  mode: AppMode
  profile: ApiProfile
  onPick: () => void
}) {
  const catalog = usePlatformModels(profile.apiBaseURL, profile.apiKey, profile.apiHeaders)
  return (
    <ModelChoices
      value={profile.model}
      baseURL={profile.apiBaseURL}
      platformModels={catalog}
      requiresVision={mode === 'screenshot'}
      manageCustom={false}
      onPick={onPick}
      onChange={(model, vision) => useSettingsStore.getState().setModeModel(mode, model, vision)}
    />
  )
}
