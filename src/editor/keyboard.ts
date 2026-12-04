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
  // Orca's main process takes Mod+W in plugin frames and closes the whole Orca tab before the page
  // sees it, so the inner tab closes on Mod+Shift+W (unbound in Orca). Mod+W stays handled for hosts
  // that pass it through.
  if (event.key.toLowerCase() !== 'w' || !hasMod || event.altKey || !activeInnerTabId) return false

  event.preventDefault()
  event.stopImmediatePropagation()
  closeTab(activeInnerTabId)
  return true
}
