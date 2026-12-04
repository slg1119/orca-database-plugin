export type SaveShortcutEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey'>

export function isOrcaSaveShortcut(event: SaveShortcutEvent): boolean {
  return (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's'
}
