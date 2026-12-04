import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleConsoleSplitKeydown } from '../../../src/editor/console/keyboard.ts'
import { handleGridKeydown, type GridKeyboardContext } from '../../../src/editor/grid/key-handler.ts'
import { createSelection } from '../../../src/editor/grid/gridLogic.ts'

function saveKeydown(key: string, metaKey: boolean, ctrlKey: boolean) {
  return {
    key,
    metaKey,
    ctrlKey,
    shiftKey: false,
    target: new EventTarget(),
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() { this.propagationStopped = true },
  }
}

const gridContext: GridKeyboardContext = {
  selection: createSelection(),
  rows: new Set<number>(),
  recordOpen: false,
  activeRow: null,
  activeCol: 0,
  rowCount: 0,
  columnCount: 0,
  applySelection() {},
  copySelection() {},
  requestPage() {},
}

test('console and grid key handlers pass Meta+S and Control+S through to Orca', () => {
  for (const [key, metaKey, ctrlKey] of [['s', true, false], ['s', false, true]] as const) {
    const consoleEvent = saveKeydown(key, metaKey, ctrlKey)
    handleConsoleSplitKeydown(consoleEvent, 45, 20, () => {})
    assert.equal(consoleEvent.defaultPrevented, false)
    assert.equal(consoleEvent.propagationStopped, false)

    const gridEvent = saveKeydown(key, metaKey, ctrlKey)
    handleGridKeydown(gridEvent, gridContext)
    assert.equal(gridEvent.defaultPrevented, false)
    assert.equal(gridEvent.propagationStopped, false)
  }
})
