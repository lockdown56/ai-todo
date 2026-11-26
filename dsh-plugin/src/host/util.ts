/**
 * Small value helpers shared across the Host half.
 *
 * Every one of these is a pure function over untrusted input: a row config
 * value, a GitLab field, or a tool argument. They never throw for a merely
 * wrong value — only `parseIid` rejects, because an issue id has no fallback.
 *
 * @module @local/task-board/host/util
 */

/**
 * Clamp an integer option, falling back when the input is not a number.
 * @param value - candidate value.
 * @param min - lowest accepted value.
 * @param max - highest accepted value.
 * @param fallback - value used when `value` is not finite.
 * @returns the clamped integer.
 */
export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

/** Trim a value into a string, or the fallback when it is blank. */
export function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

/** Byte length of a UTF-8 string. */
export function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

/**
 * Cut a UTF-8 string to a byte budget on a character boundary.
 * @param value - source text.
 * @param limit - maximum bytes.
 * @returns shortened text and whether it changed.
 */
export function clipBytes(value: string, limit: number): { text: string; truncated: boolean } {
  if (byteLength(value) <= limit) return { text: value, truncated: false }
  let bytes = 0
  let end = 0
  for (const character of value) {
    const size = byteLength(character)
    if (bytes + size > limit) break
    bytes += size
    end += character.length
  }
  return { text: value.slice(0, end), truncated: true }
}

/**
 * Expand a leading `~` against the Host home directory. The workspace registry
 * requires a fully qualified path and never expands a tilde itself.
 * @param value - configured path.
 * @returns an absolute path, or '' when unset.
 */
export function expandHome(value: string): string {
  if (value === '') return ''
  if (value !== '~' && !value.startsWith('~/') && !value.startsWith('~\\')) return value
  const home = process.env.HOME ?? process.env.USERPROFILE ?? ''
  if (home === '') return ''
  return value === '~' ? home : `${home}/${value.slice(2).replace(/\\/g, '/')}`
}

/** Encode one GitLab project path for use as a single API path segment. */
export function projectId(path: string): string {
  return encodeURIComponent(path)
}

/** Stable in-memory key for one issue of one project. */
export function issueKey(path: string, iid: number): string {
  return `${path}#${iid}`
}

/** Parse an integer issue id, rejecting anything that is not one. */
export function parseIid(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error('An issue id (iid) is required.')
  }
  return number
}

/** Parse JSON without throwing. */
export function safeParse(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

/** Whether a value is a non-null, non-array object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
