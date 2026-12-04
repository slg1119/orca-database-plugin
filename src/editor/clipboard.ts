/** Copies inside the current user gesture; this isolated frame has no clipboard permission. */
export function copyText(text: string): boolean {
  const textarea = document.createElement('textarea')
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
  textarea.value = text
  textarea.setAttribute('aria-hidden', 'true')
  textarea.tabIndex = -1
  Object.assign(textarea.style, { position: 'fixed', inset: '0 auto auto -10000px', opacity: '0' })
  document.body.append(textarea)
  textarea.focus()
  textarea.select()
  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  } finally {
    textarea.remove()
    previous?.focus()
  }
  return copied
}
