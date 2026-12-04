export type SaveShortcutEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey'>

export function isOrcaSaveShortcut(event: SaveShortcutEvent): boolean {
  return (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's'
}

export type CloseTabShortcutEvent = Pick<
  KeyboardEvent,
  'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'preventDefault' | 'stopImmediatePropagation'
>

export function isMacOSPlatform(): boolean {
  return typeof navigator !== 'undefined' && navigator.platform.toLowerCase().startsWith('mac')
}

export function handleCloseTabShortcut(
  event: CloseTabShortcutEvent,
  activeInnerTabId: string | null,
  closeTab: (id: string) => void,
  isMacOS = isMacOSPlatform(),
): boolean {
  const hasMod = isMacOS ? event.metaKey : event.ctrlKey
  if (event.key.toLowerCase() !== 'w' || !hasMod || event.shiftKey || event.altKey || !activeInnerTabId) return false

  event.preventDefault()
  event.stopImmediatePropagation()
  closeTab(activeInnerTabId)
  return true
}
