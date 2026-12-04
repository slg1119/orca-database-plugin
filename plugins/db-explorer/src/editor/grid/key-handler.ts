import { LIMITS } from '../../shared/protocol.ts'
import { isOrcaSaveShortcut } from '../keyboard.ts'
import { createSelection, selectAllLoaded, selectCell } from './gridLogic.ts'
import type { GridSelection } from './gridLogic.ts'

export type GridKeyboardEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'target' | 'preventDefault'>

export type GridKeyboardContext = {
  selection: GridSelection
  rows: Iterable<number>
  recordOpen: boolean
  activeRow: number | null
  activeCol: number
  rowCount: number
  columnCount: number
  applySelection(next: GridSelection): void
  copySelection(): void
  requestPage(page: number): void
}

export function handleGridKeydown(event: GridKeyboardEvent, context: GridKeyboardContext): void {
  if (isOrcaSaveShortcut(event)) return
  const target = event.target as HTMLElement
  if (target.matches('input, textarea, select, button')) return
  const command = event.metaKey || event.ctrlKey
  if (command && event.key.toLowerCase() === 'a') {
    event.preventDefault()
    context.applySelection(selectAllLoaded(context.selection, context.rows))
    return
  }
  if (command && event.key.toLowerCase() === 'c') {
    event.preventDefault()
    context.copySelection()
    return
  }
  if (context.recordOpen && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && context.activeRow !== null) {
    event.preventDefault()
    const nextRow = Math.max(0, Math.min(context.rowCount - 1, context.activeRow + (event.key === 'ArrowUp' ? -1 : 1)))
    context.applySelection(selectCell(createSelection(), nextRow, context.activeCol))
    context.requestPage(Math.floor(nextRow / LIMITS.pageRows))
    return
  }
  const movement: Record<string, [number, number]> = {
    ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1]
  }
  const delta = movement[event.key]
  if (!delta || !context.columnCount) return
  event.preventDefault()
  const base = context.selection.focus ?? { row: context.selection.rowFocus ?? 0, col: 0 }
  const nextRow = Math.max(0, Math.min(Math.max(0, context.rowCount - 1), base.row + delta[0]))
  const nextCol = Math.max(0, Math.min(context.columnCount - 1, base.col + delta[1]))
  context.applySelection(selectCell(context.selection, nextRow, nextCol, event.shiftKey))
  context.requestPage(Math.floor(nextRow / LIMITS.pageRows))
}
