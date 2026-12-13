import type { ModelSettings } from "../../contracts/creation-chat"

const key = ({ provider, baseUrl, historyId }: ModelSettings) => `worldforge.models:${provider}:${baseUrl}:${historyId ?? "legacy"}`

export function configuredModels(settings: ModelSettings): string[] {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(key(settings)) ?? "[]")
    const saved = Array.isArray(values) ? values.filter((value): value is string => typeof value === "string" && value.length <= 200) : []
    return [...new Set([settings.model, ...saved])].filter(Boolean).slice(0, 8)
  } catch {
    return settings.model ? [settings.model] : []
  }
}

export function rememberConfiguredModel(settings: ModelSettings) {
  try { localStorage.setItem(key(settings), JSON.stringify(configuredModels(settings))) }
  catch { /* The current model remains usable when the browser denies local storage. */ }
}
