import { useState, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { ChevronsUpDown, Check, Plus, X } from 'lucide-react'
import { useSettingsStore } from '@/lib/store/settings'
import { PROVIDERS, normalizeBaseURL } from '@/lib/providers'
import { DEFAULT_API_BASE_URL } from '../../../shared/api-profile'
import { modelsURL } from '../../../shared/proxy'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'

const defaultBaseURLs = PROVIDERS.map((p) => ({ value: p.baseURL, label: p.name }))

function isCustomEndpoint(input: string): boolean {
  try {
    modelsURL(input)
    return true
  } catch {
    return false
  }
}

/**
 * API Base URL picker: same combobox behaviour as SelectModel — pick a preset,
 * or paste an OpenAI-compatible endpoint to remember it for next time.
 */
export function SelectBaseURL({
  id,
  value,
  onChange,
  disabled,
  className
}: {
  id?: string
  value?: string
  onChange?: (value: string) => void
  disabled?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [searchValue, setSearchValue] = useState('')
  const { customBaseURLs, updateSetting } = useSettingsStore()

  const urls = useMemo(() => {
    // A URL saved as custom before it became a preset would otherwise show up twice
    const customItems = customBaseURLs
      .filter((u) => !defaultBaseURLs.some((d) => d.value === u))
      .map((u) => ({ value: u, label: u, isCustom: true }))
    const defaultItems = defaultBaseURLs.map((u) => ({ ...u, isCustom: false }))
    return [...customItems, ...defaultItems]
  }, [customBaseURLs])

  const addCustomBaseURL = (newURL: string) => {
    const newValue = newURL.trim()
    if (!newValue) return
    const exists = urls.some((u) => u.value === newValue)
    if (exists) {
      onChange?.(newValue)
      setOpen(false)
      setSearchValue('')
      return
    }
    updateSetting('customBaseURLs', [...customBaseURLs, newValue])
    onChange?.(newValue)
    setSearchValue('')
    setOpen(false)
  }

  const deleteCustomBaseURL = (val: string) => {
    updateSetting(
      'customBaseURLs',
      customBaseURLs.filter((u) => u !== val)
    )
    if (value === val) {
      onChange?.('')
    }
  }

  const current = normalizeBaseURL(value || DEFAULT_API_BASE_URL)
  const selected = urls.find((u) => normalizeBaseURL(u.value) === current)
  const search = searchValue.trim().toLowerCase()
  const filtered = urls.filter((u) => `${u.label} ${u.value}`.toLowerCase().includes(search))
  const showCreate =
    !!search &&
    !filtered.some((u) => normalizeBaseURL(u.value) === normalizeBaseURL(searchValue)) &&
    isCustomEndpoint(searchValue)

  // A search left over from last time would silently hide most of the list
  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) setSearchValue('')
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          aria-label="选择 API 平台"
          aria-expanded={open}
          disabled={disabled}
          className={cn('w-60 justify-between overflow-hidden', className)}
        >
          <span className="truncate">{selected?.label || current}</span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent collisionPadding={8} className="w-80 max-w-[calc(100vw-16px)] p-0">
        <Command shouldFilter={false} label="API 平台">
          <CommandInput
            placeholder="搜索平台，或粘贴 API 地址"
            className="h-9"
            value={searchValue}
            onValueChange={setSearchValue}
          />
          <CommandList>
            {!showCreate && (
              <CommandEmpty>未找到平台。自定义地址须以 https:// 或 http:// 开头。</CommandEmpty>
            )}
            <CommandGroup>
              {filtered.map((u) => (
                <div key={u.value} className="group flex">
                  <CommandItem
                    value={u.value}
                    onSelect={() => {
                      onChange?.(u.value)
                      setSearchValue('')
                      setOpen(false)
                    }}
                    className="flex-1 overflow-hidden"
                  >
                    <span className="min-w-0">
                      <span className="block truncate">{u.label}</span>
                      {!u.isCustom && (
                        <span className="block truncate text-xs text-muted-foreground">
                          {u.value}
                        </span>
                      )}
                    </span>
                    <Check
                      className={cn(
                        'ml-auto',
                        selected?.value === u.value ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                  </CommandItem>
                  {u.isCustom && (
                    <div className="hidden group-hover:flex">
                      <button
                        type="button"
                        aria-label={`删除地址 ${u.value}`}
                        className="text-gray-400 hover:text-red-500 cursor-pointer"
                        onClick={() => deleteCustomBaseURL(u.value)}
                      >
                        <X className="h-6 w-6" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
              {showCreate && (
                <CommandItem
                  value={`create-${searchValue}`}
                  onSelect={() => addCustomBaseURL(searchValue)}
                  className="!text-blue-600"
                >
                  <Plus className="mr-2 h-4 w-4" />
                  使用 {searchValue.trim()}
                </CommandItem>
              )}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
