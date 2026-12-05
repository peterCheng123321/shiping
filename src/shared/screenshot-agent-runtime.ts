export const AGENT_LANGUAGE_LABELS = {
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  python: 'Python 3',
  c: 'C',
  cpp: 'C++'
} as const

export type AgentLanguage = keyof typeof AGENT_LANGUAGE_LABELS
export type AgentLanguageSetting = AgentLanguage | 'auto'
export type AgentRuntimeStatus = { language: AgentLanguage; available: boolean; detail: string }

export function isAgentLanguage(value: unknown): value is AgentLanguage {
  return typeof value === 'string' && Object.hasOwn(AGENT_LANGUAGE_LABELS, value)
}

export function normalizeAgentLanguageSetting(value: unknown): AgentLanguageSetting {
  return isAgentLanguage(value) ? value : 'auto'
}
