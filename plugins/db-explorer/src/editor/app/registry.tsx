import type { JSX } from 'preact'
import type { ConnectionConfig } from '../../shared/model.ts'
import type { EditorServices } from '../services.ts'
import type { TabState } from '../store/tabs.ts'
import { useCallback } from 'preact/hooks'
import { setGridInspectorSelection } from '../shell/state.ts'
import type { GridInspectorSelection } from '../shell/state.ts'
import { ConnectionForm } from '../connection/ConnectionForm.tsx'
import { ConsoleTab } from '../console/ConsoleTab.tsx'
import { NoSqlConsoleTab } from '../console/NoSqlConsoleTab.tsx'
import { DDLTab } from '../ddl/DDLTab.tsx'
import { ResultGrid } from '../grid/ResultGrid.tsx'
import { TableTab } from '../table/TableTab.tsx'
import { MongoCollectionTab } from '../table/MongoCollectionTab.tsx'
import { RedisKeyTab } from '../table/RedisKeyTab.tsx'

export type TabView = (props: { tab: TabState; conn: ConnectionConfig; services: EditorServices; isActive: boolean }) => JSX.Element

function PendingTab({ tab }: { tab: TabState }): JSX.Element {
  return <section class="empty-view"><div class="empty-glyph">⌁</div><h1>{tab.title}</h1><p>This view will appear here when its editor module is ready.</p></section>
}

function DdlView(props: { tab: TabState; conn: ConnectionConfig; services: EditorServices; isActive: boolean }): JSX.Element {
  return props.tab.kind === 'ddl'
    ? <DDLTab tab={props.tab} conn={props.conn} services={props.services} />
    : <PendingTab tab={props.tab} />
}

function ConnectionView(props: { tab: TabState; conn: ConnectionConfig; services: EditorServices; isActive: boolean }): JSX.Element {
  return props.tab.kind === 'connection'
    ? <ConnectionForm tab={props.tab} conn={props.conn} services={props.services} />
    : <PendingTab tab={props.tab} />
}

function ConsoleView(props: { tab: TabState; conn: ConnectionConfig; services: EditorServices; isActive: boolean }): JSX.Element {
  const onSelectionChange = useCallback((selection: Omit<GridInspectorSelection, 'tabId'>) => {
    setGridInspectorSelection(props.isActive ? { ...selection, tabId: props.tab.id } : null)
  }, [props.tab.id, props.isActive])
  return props.tab.kind === 'console'
    ? <ConsoleTab
        tabId={props.tab.id}
        isActive={props.isActive}
        conn={props.conn}
        consoleId={props.tab.consoleId}
        services={props.services}
        renderResult={result => <ResultGrid {...result} tabId={props.tab.id} isActive={props.isActive} onSelectionChange={onSelectionChange} services={props.services} />}
      />
    : <PendingTab tab={props.tab} />
}

function TableView(props: { tab: TabState; conn: ConnectionConfig; services: EditorServices; isActive: boolean }): JSX.Element {
  const onSelectionChange = useCallback((selection: Omit<GridInspectorSelection, 'tabId'>) => {
    setGridInspectorSelection(props.isActive ? { ...selection, tabId: props.tab.id } : null)
  }, [props.tab.id, props.isActive])
  return props.tab.kind === 'table'
    ? <TableTab tabId={props.tab.id} isActive={props.isActive} onSelectionChange={onSelectionChange} conn={props.conn} schema={props.tab.schema} table={props.tab.table} services={props.services} />
    : <PendingTab tab={props.tab} />
}

function NoSqlConsoleView(props: { tab: TabState; conn: ConnectionConfig; services: EditorServices; isActive: boolean }): JSX.Element {
  const onSelectionChange = useCallback((selection: Omit<GridInspectorSelection, 'tabId'>) => {
    setGridInspectorSelection(props.isActive ? { ...selection, tabId: props.tab.id } : null)
  }, [props.tab.id, props.isActive])
  return props.tab.kind === 'nosql-console'
    ? <NoSqlConsoleTab tabId={props.tab.id} consoleId={props.tab.consoleId} conn={props.conn} isActive={props.isActive} services={props.services} onSelectionChange={onSelectionChange} />
    : <PendingTab tab={props.tab} />
}

function RedisKeyView(props: { tab: TabState; conn: ConnectionConfig; services: EditorServices; isActive: boolean }): JSX.Element {
  const onSelectionChange = useCallback((selection: Omit<GridInspectorSelection, 'tabId'>) => {
    setGridInspectorSelection(props.isActive ? { ...selection, tabId: props.tab.id } : null)
  }, [props.tab.id, props.isActive])
  return props.tab.kind === 'redis-key'
    ? <RedisKeyTab tabId={props.tab.id} databaseIndex={props.tab.databaseIndex} redisKey={props.tab.key} conn={props.conn} services={props.services} isActive={props.isActive} onSelectionChange={onSelectionChange} />
    : <PendingTab tab={props.tab} />
}

function MongoCollectionView(props: { tab: TabState; conn: ConnectionConfig; services: EditorServices; isActive: boolean }): JSX.Element {
  const onSelectionChange = useCallback((selection: Omit<GridInspectorSelection, 'tabId'>) => {
    setGridInspectorSelection(props.isActive ? { ...selection, tabId: props.tab.id } : null)
  }, [props.tab.id, props.isActive])
  return props.tab.kind === 'mongo-collection'
    ? <MongoCollectionTab tabId={props.tab.id} database={props.tab.database} collection={props.tab.collection} conn={props.conn} services={props.services} isActive={props.isActive} onSelectionChange={onSelectionChange} />
    : <PendingTab tab={props.tab} />
}

export const tabViews: Partial<Record<TabState['kind'], TabView>> = {
  console: ConsoleView,
  'nosql-console': NoSqlConsoleView,
  table: TableView,
  'redis-key': RedisKeyView,
  'mongo-collection': MongoCollectionView,
  ddl: DdlView,
  connection: ConnectionView
}
