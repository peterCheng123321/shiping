import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Eye, EyeOff } from 'lucide-react'
import { useSettingsStore, type AppMode } from '@/lib/store/settings'
import { Button } from '@/components/ui/button'
import { SelectBaseURL } from '@/settings/SelectBaseURL'
import { findProvider, normalizeBaseURL, PROVIDERS } from '@/lib/providers'
import { usePlatformModels } from '@/lib/platform-models'
import { isMac } from '@/lib/utils/env'
import { ModelCatalogStatus, SelectModel } from '@/settings/SelectModel'

/** Preselected for a first setup, so a key alone is enough. */
const RECOMMENDED_BASE_URL = PROVIDERS.find((p) => p.id === 'deepseek')!.baseURL

export function PrerequisitesChecker({ mode }: { mode: AppMode }) {
  const configured = useSettingsStore((s) => s.hasConfiguredApi)
  const agentEnabled = useSettingsStore(
    (s) => isMac && mode === 'screenshot' && s.screenshotAgentEnabled
  )
  const hasKey = useSettingsStore(
    (s) => !!s.apiKey.trim() || s.apiProfiles.some((p) => !!p.apiKey.trim())
  )
  useEffect(() => {
    if (hasKey && !configured) useSettingsStore.getState().markApiConfigured()
  }, [hasKey, configured])
  return configured || hasKey || agentEnabled ? null : <SetupForm mode={mode} />
}

function SetupForm({ mode }: { mode: AppMode }) {
  const navigate = useNavigate()
  const profile = useSettingsStore((s) =>
    s.apiProfiles.find(
      (p) => p.id === (mode === 'screenshot' ? s.screenshotProfileId : s.conversationProfileId)
    )
  )
  const remembered = useSettingsStore((s) => s.modelByBaseURL)
  const [pickedBaseURL, setInputApiBaseURL] = useState<string | null>(null)
  const inputApiBaseURL = pickedBaseURL ?? (profile?.apiBaseURL || RECOMMENDED_BASE_URL)
  const endpoint = normalizeBaseURL(inputApiBaseURL)
  const [draftKeys, setDraftKeys] = useState<Record<string, string>>({})
  const [draftModels, setDraftModels] = useState<Record<string, string>>({})
  const inputApiKey = draftKeys[endpoint] || ''
  const sameEndpoint = profile && normalizeBaseURL(profile.apiBaseURL) === endpoint
  const model =
    draftModels[endpoint] ??
    (remembered[endpoint] ||
      (sameEndpoint && profile.model) ||
      findProvider(endpoint)?.defaultModel ||
      '')
  const catalog = usePlatformModels(endpoint, inputApiKey, sameEndpoint ? profile.apiHeaders : '')
  const vision =
    catalog.status === 'ready' ? catalog.models.find((m) => m.id === model)?.vision : undefined
  const unusable = mode === 'screenshot' && vision === false
  const [showApiKey, setShowApiKey] = useState(false)
  const ready = !!inputApiKey.trim() && !!model.trim() && !unusable

  const save = () => {
    const store = useSettingsStore.getState()
    if (profile) store.setActiveProfile(profile.id)
    store.setApiBaseURL(inputApiBaseURL)
    store.setModel(model)
    if (inputApiKey.trim())
      store.updateCredential({
        apiKey: inputApiKey.trim(),
        ...(!sameEndpoint && { apiHeaders: '' })
      })
    if (profile && vision !== undefined) store.updateProfile(profile.id, { vision })
  }

  return (
    <div className="fixed inset-x-0 top-9 bottom-0 flex overflow-auto bg-black/50 p-3">
      <form
        aria-labelledby="setup-heading"
        className="m-auto w-full max-w-120 rounded-lg bg-white p-5 shadow-lg"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready) save()
        }}
      >
        <h1 id="setup-heading" className="mb-2 text-xl font-bold">
          欢迎使用识屏
        </h1>
        <div className="text-sm text-gray-600">
          选好平台，填入 API Key，再确认要用的模型。
          {findProvider(inputApiBaseURL)?.id === 'deepseek' && (
            <a
              href="https://platform.deepseek.com/"
              target="_blank"
              rel="noreferrer"
              className="text-blue-500 mx-1"
            >
              获取 DeepSeek API Key
            </a>
          )}
        </div>

        <div className="space-y-2 my-4">
          <div>
            <label htmlFor="setup-api-url" className="block text-sm font-medium text-gray-700">
              API 平台{' '}
              <span className="text-xs font-normal text-gray-500">(也支持自定义 API 地址)</span>
            </label>
            <SelectBaseURL
              id="setup-api-url"
              className="w-full"
              value={inputApiBaseURL}
              onChange={setInputApiBaseURL}
            />
          </div>

          <div>
            <label htmlFor="setup-api-key" className="block text-sm font-medium text-gray-700">
              API Key
            </label>
            <div className="flex">
              <input
                id="setup-api-key"
                type={showApiKey ? 'text' : 'password'}
                autoFocus
                required
                autoComplete="off"
                spellCheck={false}
                value={inputApiKey}
                onChange={(e) => setDraftKeys({ ...draftKeys, [endpoint]: e.target.value })}
                className="min-w-0 flex-1 px-3 py-2 border border-gray-300 rounded-l-md bg-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="请输入 API Key"
              />
              <Button
                type="button"
                aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                variant="ghost"
                size="icon"
                onClick={() => setShowApiKey(!showApiKey)}
                className="border border-l-0 rounded-l-none rounded-r-md h-9 w-9 hover:border-none"
              >
                {showApiKey ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
              </Button>
            </div>
          </div>
          <div>
            <label htmlFor="setup-model" className="block text-sm font-medium">
              模型
            </label>
            <SelectModel
              id="setup-model"
              className="w-full bg-white"
              value={model}
              baseURL={endpoint}
              platformModels={catalog}
              requiresVision={mode === 'screenshot'}
              manageCustom={false}
              onChange={(next) => setDraftModels({ ...draftModels, [endpoint]: next })}
            />
            {unusable && (
              <p role="alert" className="mt-1 text-xs text-amber-800">
                这个模型只支持文字，请选择可识图的模型。
              </p>
            )}
            <ModelCatalogStatus catalog={catalog} />
          </div>
        </div>

        <div className="flex gap-3">
          <Button type="submit" disabled={!ready} className="flex-1">
            开始使用
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              save()
              navigate('/settings?tab=ai')
            }}
            className="flex-1"
          >
            更多设置
          </Button>
        </div>
        {isMac && mode === 'screenshot' && (
          <Button asChild variant="link" className="mt-2 h-auto px-0">
            <Link to="/settings?tab=screenshot">设置 Agent 测试</Link>
          </Button>
        )}
      </form>
    </div>
  )
}
