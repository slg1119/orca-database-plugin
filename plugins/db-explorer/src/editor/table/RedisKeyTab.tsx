import { useCallback, useEffect, useMemo, useState } from 'preact/hooks'
import type { JSX } from 'preact'
import type { Column, ConnectionConfig } from '../../shared/model.ts'
import type { RedisKeyView } from '../../shared/protocol.ts'
import type { EditorServices } from '../services.ts'
import { Grid } from '../grid/Grid.tsx'
import type { GridFilterState, GridPage, GridSortState, GridSource } from '../grid/types.ts'
import type { GridInspectorSelection } from '../shell/state.ts'
import { activeResultStatus } from '../shell/state.ts'

export function RedisKeyTab(props: {
  conn: ConnectionConfig
  databaseIndex: number
  redisKey: string
  services: EditorServices
  tabId: string
  isActive: boolean
  onSelectionChange(selection: Omit<GridInspectorSelection, 'tabId'>): void
}): JSX.Element {
  const [view, setView] = useState<RedisKeyView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sort, setSort] = useState<GridSortState>([])
  const [filter, setFilter] = useState<GridFilterState>({ columns: {}, search: '' })

  const load = useCallback(async (append = false) => {
    setBusy(true)
    setError('')
    try {
      const current = append ? view : null
      const answer = await props.services.withPassword(props.conn, () => props.services.request('redis.key', {
        conn: props.conn,
        databaseIndex: props.databaseIndex,
        key: props.redisKey,
        ...(current?.nextCursor ? { cursor: current.nextCursor } : {}),
        ...(current && ['list', 'zset'].includes(current.type) ? { offset: current.rows.length } : {}),
        count: 200
      }))
      setView(current && append
        ? { ...answer, rows: [...current.rows, ...answer.rows], columns: answer.columns.length ? answer.columns : current.columns }
        : answer)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : String(requestError))
    } finally {
      setBusy(false)
    }
  }, [props.conn, props.databaseIndex, props.redisKey, props.services, view])

  useEffect(() => { void load(false) }, [props.conn.id, props.databaseIndex, props.redisKey])
  useEffect(() => {
    if (props.isActive) activeResultStatus.value = { tabId: props.tabId, rowCount: view?.length ?? view?.rows.length ?? null, elapsedMs: null }
  }, [props.isActive, props.tabId, view])

  const rows = view?.rows ?? []
  const columns: Column[] = view?.columns ?? []
  const source: GridSource = useMemo(() => ({
    columns,
    async load(offset: number, limit: number): Promise<GridPage> {
      return { rows: rows.slice(offset, offset + limit), total: rows.length, hasMore: false }
    },
    async cell(row: number, col: number): Promise<{ value: string | null; kind: 'text' | 'hex' }> {
      const item = rows[row]?.[col] ?? null
      return { value: item === null ? null : String(item), kind: 'text' }
    }
  }), [columns, rows])

  const ttl = view?.ttl === -1 ? 'No expiry' : view?.ttl === -2 ? 'Key missing' : view ? `${view.ttl}s` : '—'
  const toolbar = <>
    <span class="nosql-result-summary">{view?.length === null || view?.length === undefined ? '' : `${view.length.toLocaleString()} ${view.type === 'string' ? 'bytes' : 'items'}`}</span>
    <span class="redis-key-ttl">TTL {ttl}</span>
    {view?.memoryBytes !== null && view?.memoryBytes !== undefined && <span>{view.memoryBytes.toLocaleString()} bytes</span>}
    <button type="button" onClick={() => void load(false)} disabled={busy}>{busy ? 'Loading…' : 'Refresh'}</button>
    {view?.hasMore && <button type="button" onClick={() => void load(true)} disabled={busy}>Load more</button>}
  </>

  return <section class="redis-key-tab">
    <header class="nosql-object-heading"><div><p class="eyebrow">REDIS KEY · DB {props.databaseIndex}</p><h1>{props.redisKey}</h1></div><span>{view?.type ?? 'Loading'}</span></header>
    {error && <div class="nosql-error" role="alert">{error}<button type="button" onClick={() => void load(false)}>Retry</button></div>}
    {view?.type === 'string' ? <div class="redis-string-view"><div class="redis-value-heading"><strong>{view.jsonValue ? 'JSON' : 'String'}</strong><span>{view.length?.toLocaleString() ?? 0} bytes</span></div><pre>{view.jsonValue ?? view.textValue ?? ''}</pre></div> : view && <Grid source={source} sort={sort} onSortChange={setSort} filter={filter} onFilterChange={setFilter} services={props.services} toolbar={toolbar} onSelectionChange={props.isActive ? props.onSelectionChange : undefined} />}
  </section>
}
