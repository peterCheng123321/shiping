import { useState, useMemo, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { ChevronsUpDown, Check, Plus, X, LoaderCircle, RotateCw } from 'lucide-react'
import { useSettingsStore } from '@/lib/store/settings'
import { savedModelsAt } from '@/lib/api-profiles'
import {
  PROVIDERS,
  cjkSpacing,
  findProvider,
  getProviderModels,
  normalizeBaseURL,
  type PlatformModel
} from '@/lib/providers'
import type { PlatformModelsState } from '@/lib/platform-models'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'

interface ModelOption {
  id: string
  isCustom?: boolean
  /** Muted tag after the ID, e.g. why the entry may not work */
  note?: string
}

/**
 * Model picker whose list follows the API Base URL: the recommended models in
 * that platform's own spelling, the user's custom models for it, and the full
 * list the platform reports. For an unrecognised platform every known
 * spelling is listed for reference.
 */
interface ModelChoicesProps {
  value: string
  onChange: (model: string, vision?: boolean) => void
  baseURL: string
  platformModels: PlatformModelsState & { reload: () => void }
  requiresVision?: boolean
  manageCustom?: boolean
}

/** Connection feedback for the endpoint being edited. Gateways without a list can still use a typed ID. */
export function ModelCatalogStatus({ catalog }: { catalog: ModelChoicesProps['platformModels'] }) {
  if (catalog.status === 'idle') return null
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <span role="status">
        {catalog.status === 'loading'
          ? '正在获取模型列表…'
          : catalog.status === 'ready'
            ? `已获取 ${catalog.models.length} 个平台模型`
            : catalog.error}
      </span>
      {catalog.status !== 'loading' && (
        <button type="button" onClick={catalog.reload} className="underline">
          {catalog.status === 'error' ? '重试' : '刷新列表'}
        </button>
      )}
    </div>
  )
}

export function SelectModel({
  id,
  disabled,
  className,
  ...choices
}: ModelChoicesProps & { id?: string; disabled?: boolean; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          aria-label={`选择模型，当前${choices.value || '未设置'}`}
          aria-expanded={open}
          disabled={disabled}
          className={cn('w-60 justify-between overflow-hidden', className)}
        >
          <span className="truncate">{choices.value || '选择模型'}</span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent collisionPadding={8} className="w-80 max-w-[calc(100vw-16px)] p-0">
        <ModelChoices {...choices} onPick={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}

export function ModelChoices({
  value,
  onChange,
  baseURL,
  platformModels,
  requiresVision = false,
  manageCustom = true,
  onPick
}: ModelChoicesProps & { onPick: () => void }) {
  const [searchValue, setSearchValue] = useState('')
  const { apiProfiles, customModels, customModelsByBaseURL, addCustomModel, removeCustomModel } =
    useSettingsStore()

  const provider = findProvider(baseURL)
  const platform = platformModels.status === 'ready' ? platformModels.models : undefined
  const saved = useMemo(() => savedModelsAt(apiProfiles, baseURL), [apiProfiles, baseURL])

  const groups = useMemo(() => {
    const listed = platform && new Set(platform.map((m) => m.id))
    const presetGroups = (provider ? [provider] : PROVIDERS).map((p) => ({
      heading: cjkSpacing(provider ? `${p.name}推荐` : `${p.name}写法`),
      options: getProviderModels(p).map(
        (id): ModelOption => ({
          id,
          // Only meaningful against the platform the URL actually points at
          note: provider && listed && !listed.has(id) ? '平台未列出' : undefined
        })
      )
    }))
    const presetIds = new Set(presetGroups.flatMap((g) => g.options.map((o) => o.id)))

    const ownCustom = customModelsByBaseURL[normalizeBaseURL(baseURL)] ?? []
    const customIds = new Set([...ownCustom, ...customModels])
    const custom = [...new Set([...saved.keys(), ...customIds])]
      .filter((id) => !presetIds.has(id))
      .map((id): ModelOption => ({ id, isCustom: customIds.has(id) }))
    const customGroup = { heading: '已保存的模型', options: custom }

    const platformGroup = platform && buildPlatformGroup(platform, presetIds, custom)
    return provider
      ? [customGroup, ...presetGroups, ...(platformGroup ? [platformGroup] : [])]
      : [customGroup, ...(platformGroup ? [platformGroup] : []), ...presetGroups]
  }, [provider, platform, baseURL, customModels, customModelsByBaseURL, saved])

  const visionById = useMemo(() => {
    const flags = new Map(saved)
    for (const m of platform ?? []) if (m.vision !== undefined) flags.set(m.id, m.vision)
    return flags
  }, [platform, saved])
  const allOptions = groups.flatMap((g) => g.options)
  const search = searchValue.trim().toLowerCase()
  const matches = (o: ModelOption) => o.id.toLowerCase().includes(search)
  const showCreate = !!search && !allOptions.some((o) => o.id.toLowerCase() === search)

  const select = (id: string) => {
    onChange(id, visionById.get(id))
    onPick()
  }

  const createCustomModel = () => {
    const id = searchValue.trim()
    if (!id) return
    addCustomModel(baseURL, id)
    select(id)
  }

  const deleteCustomModel = (id: string) => {
    removeCustomModel(baseURL, id)
    if (value === id) {
      onChange('')
    }
  }

  return (
    <Command shouldFilter={false} label="选择模型" className="min-h-0">
      <CommandInput
        placeholder="搜索模型，或输入完整模型 ID"
        className="h-9"
        value={searchValue}
        onValueChange={setSearchValue}
      />
      <CommandList className="max-h-[min(18rem,48vh,var(--radix-popover-content-available-height))]">
        <CommandEmpty>未找到结果</CommandEmpty>
        {groups.map((group) => {
          const options = group.options.filter(matches)
          if (options.length === 0) return null
          return (
            <CommandGroup key={group.heading} heading={group.heading}>
              {options.map((o) => (
                <div key={o.id} className="group flex">
                  <CommandItem
                    value={o.id}
                    disabled={requiresVision && visionById.get(o.id) === false}
                    onSelect={() => select(o.id)}
                    className="flex-1 overflow-hidden"
                  >
                    <span className="truncate">{o.id}</span>
                    {(o.note || visionById.get(o.id) === false) && (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {visionById.get(o.id) === false ? '仅文本' : o.note}
                      </span>
                    )}
                    <Check
                      className={cn('ml-auto', value === o.id ? 'opacity-100' : 'opacity-0')}
                    />
                  </CommandItem>
                  {o.isCustom && manageCustom && (
                    <div className="hidden group-hover:flex">
                      <button
                        type="button"
                        aria-label={`删除自定义模型 ${o.id}`}
                        className="text-gray-400 hover:text-red-500 cursor-pointer"
                        onClick={() => deleteCustomModel(o.id)}
                      >
                        <X className="h-6 w-6" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </CommandGroup>
          )
        })}
        {!search && <PlatformStatus state={platformModels} needsKey={!provider?.publicModelList} />}
        {showCreate && (
          <CommandGroup>
            <CommandItem
              value={`create-${searchValue}`}
              onSelect={createCustomModel}
              className="!text-blue-600"
            >
              <Plus className="mr-2 h-4 w-4" />
              使用 “{searchValue.trim()}”
            </CommandItem>
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  )
}

/**
 * The platform's own models not already listed above. All of them: a text-only
 * model is fine for 对话模式, so those are only tagged, for 截图模式's sake
 */
function buildPlatformGroup(
  platform: PlatformModel[],
  presetIds: Set<string>,
  custom: ModelOption[]
) {
  const shown = new Set([...presetIds, ...custom.map((o) => o.id)])
  const options = platform
    .filter((m) => !shown.has(m.id))
    .map((m): ModelOption => ({ id: m.id, note: m.vision === false ? '仅文本' : undefined }))
    .sort((a, b) => a.id.localeCompare(b.id))
  return {
    heading: `平台上的全部模型（${options.length}）`,
    options
  }
}

/** Where the platform's model list is at, while it isn't ready to be shown as a group */
function PlatformStatus({
  state,
  needsKey
}: {
  state: PlatformModelsState & { reload: () => void }
  needsKey: boolean
}) {
  let item: ReactNode = null
  if (state.status === 'idle' && needsKey) {
    item = (
      <CommandItem disabled value="platform-idle" className="text-xs">
        填写 API Key 后可加载平台的完整模型列表
      </CommandItem>
    )
  } else if (state.status === 'loading') {
    item = (
      <CommandItem disabled value="platform-loading" className="text-xs">
        <LoaderCircle className="h-4 w-4 animate-spin" />
        正在获取平台的模型列表…
      </CommandItem>
    )
  } else if (state.status === 'error') {
    item = (
      <CommandItem value="platform-retry" onSelect={state.reload} className="text-xs">
        <RotateCw className="h-4 w-4" />
        获取失败：{state.error}，点击重试
      </CommandItem>
    )
  }
  return item && <CommandGroup heading="平台上的全部模型">{item}</CommandGroup>
}
