/**
 * Clipboard writing with a fallback.
 *
 * The clipboard API needs a secure context, so a Host reached over plain HTTP
 * falls back to a transient selection. The fallback is kept exactly for that
 * reason rather than being an unused branch.
 *
 * @module @local/task-board/client/clipboard
 */

/**
 * Copy text through the clipboard, reporting one outcome.
 * @param value - text to copy.
 * @returns whether the copy succeeded.
 */
export async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    try {
      const area = document.createElement('textarea')
      area.value = value
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(area)
      return ok
    } catch {
      return false
    }
  }
}
