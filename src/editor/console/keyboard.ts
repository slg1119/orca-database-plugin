import { isOrcaSaveShortcut } from '../keyboard.ts'

export type ConsoleSplitKeyEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'preventDefault'>

export function handleConsoleSplitKeydown(
  event: ConsoleSplitKeyEvent,
  editorPercent: number,
  minimum: number,
  setEditorPercent: (value: number) => void,
): void {
  if (isOrcaSaveShortcut(event)) return
  const step = event.shiftKey ? 10 : 2
  if (event.key === 'ArrowUp') setEditorPercent(editorPercent - step)
  else if (event.key === 'ArrowDown') setEditorPercent(editorPercent + step)
  else if (event.key === 'Home') setEditorPercent(minimum)
  else if (event.key === 'End') setEditorPercent(100 - minimum)
  else return
  event.preventDefault()
}
