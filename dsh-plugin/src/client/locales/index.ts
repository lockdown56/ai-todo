/**
 * The locale dictionaries the page registers.
 *
 * The Client locale service takes one namespace and a dictionary per locale id,
 * so both halves are collected here rather than at the registration site.
 *
 * @module @local/task-board/client/locales
 */
import { dictionary as en } from './en.ts'
import { dictionary as zh } from './zh.ts'
import type { DictionaryKey } from './en.ts'

export type { DictionaryKey }

/** Locale namespace this plugin owns. */
export const NS = 'taskBoard'

/** The registered dictionaries, keyed by locale id. */
export const dictionaries = { en, zh }

/** One translated key, as the page receives it from the locale service. */
export type TranslateKey = DictionaryKey

/** The translate function the framework injects into the page. */
export type Translate = (key: TranslateKey) => string

/**
 * Fill `{name}` placeholders in one message.
 * @param t - translate function.
 * @param template - message with placeholders.
 * @param params - values by placeholder name.
 * @returns the filled message.
 */
export function format(
  t: Translate,
  template: string,
  params?: Record<string, string | number>,
): string {
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (
    name in params ? String(params[name]) : match
  ))
}

/**
 * Relative age for a sync timestamp.
 * @param at - epoch milliseconds.
 * @param t - translate function.
 * @returns a short relative label.
 */
export function ageText(at: number, t: Translate): string {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (seconds < 10) return t('updatedNow')
  if (seconds < 60) return format(t, t('updatedAgo'), { age: `${seconds}s` })
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return format(t, t('updatedAgo'), { age: `${minutes}m` })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return format(t, t('updatedAgo'), { age: `${hours}h` })
  return format(t, t('updatedAgo'), { age: `${Math.round(hours / 24)}d` })
}

/**
 * Format a GitLab timestamp as a short local date.
 * @param value - GitLab ISO timestamp.
 * @returns `YYYY-MM-DD`, or '' when unset.
 */
export function dateText(value: string): string {
  if (typeof value !== 'string' || value === '') return ''
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10)
  const month = String(parsed.getMonth() + 1).padStart(2, '0')
  const day = String(parsed.getDate()).padStart(2, '0')
  return `${parsed.getFullYear()}-${month}-${day}`
}
