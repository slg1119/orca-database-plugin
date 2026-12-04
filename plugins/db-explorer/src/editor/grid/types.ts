import type { Cell, Column } from '../../shared/model.ts'

export type GridPage = { rows: Cell[][]; total: number | null; hasMore: boolean }

export interface GridSource {
  readonly columns: Column[]
  /** Rows in the current sort/filter order; total = filtered total when known. */
  load(offset: number, limit: number): Promise<GridPage>
  /** Whole value of a cell for the value panel. */
  cell(row: number, col: number): Promise<{ value: string | null; kind: 'text' | 'hex' }>
}

export type GridSortState = { column: number; dir: 'asc' | 'desc' }[]
export type GridFilterState = { columns: Record<number, string>; search: string }
