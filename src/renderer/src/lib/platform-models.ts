import { useCallback, useEffect, useState } from 'react'
import { findProvider, normalizeBaseURL, type PlatformModel } from './providers'
import { useSettingsStore } from './store/settings'

export type PlatformModelsState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; models: PlatformModel[] }
  | { status: 'error'; error: string }

type ModelListResult = { models: PlatformModel[] } | { error: string }

/** Session cache keyed by URL + key + headers; failures are dropped so a retry refetches */
const cache = new Map<string, Promise<ModelListResult>>()

/** Wait for typing in the URL / API Key fields to settle before hitting the network */
const FETCH_DELAY_MS = 600

/**
 * The model list the platform behind `baseURL` reports, fetched once per
 * URL + key + headers for the session. Stays `idle` while an API key is required but missing.
 */
export function usePlatformModels(baseURL: string, apiKey: string, headers: string) {
  const networkProxy = useSettingsStore((state) => state.networkProxy)
  const [snapshot, setSnapshot] = useState<{ key: string; state: PlatformModelsState } | null>(null)
  const [attempt, setAttempt] = useState(0)

  const url = normalizeBaseURL(baseURL)
  const key = apiKey.trim()
  const cacheKey = `${url}\n${key}\n${headers}\n${JSON.stringify(networkProxy)}`
  const provider = findProvider(url)
  const canFetch = !!key || !!provider?.publicModelList
  const query = provider?.modelListQuery
  const visionCatalog = provider?.visionCatalog

  useEffect(() => {
    if (!canFetch) return
    let cancelled = false
    const run = () => {
      let request = cache.get(cacheKey)
      if (!request) {
        request = window.api
          .listModels(url, key, { query, visionCatalog, headers })
          .catch((): ModelListResult => ({ error: '获取模型列表失败' }))
        cache.set(cacheKey, request)
      }
      request.then((result) => {
        if ('error' in result && cache.get(cacheKey) === request) cache.delete(cacheKey)
        if (cancelled) return
        setSnapshot({
          key: cacheKey,
          state:
            'error' in result
              ? { status: 'error', error: result.error }
              : { status: 'ready', models: result.models }
        })
      })
    }
    if (cache.has(cacheKey)) {
      run()
      return () => {
        cancelled = true
      }
    }
    const timer = setTimeout(run, FETCH_DELAY_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [cacheKey, canFetch, url, key, headers, query, visionCatalog, attempt])

  const reload = useCallback(() => {
    cache.delete(cacheKey)
    setSnapshot(null)
    setAttempt((n) => n + 1)
  }, [cacheKey])

  const state: PlatformModelsState = !canFetch
    ? { status: 'idle' }
    : snapshot?.key === cacheKey
      ? snapshot.state
      : { status: 'loading' }
  return { ...state, reload }
}
