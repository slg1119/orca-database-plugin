import type { JSX } from 'preact'
import type { ConnectionConfig } from '../../shared/model.ts'
import type { EditorServices } from '../services.ts'
import type { TabState } from '../store/tabs.ts'
import { ConnectionForm } from '../connection/ConnectionForm.tsx'
import { DDLTab } from '../ddl/DDLTab.tsx'

export type TabView = (props: { tab: TabState; conn: ConnectionConfig; services: EditorServices }) => JSX.Element

function PendingTab({ tab }: { tab: TabState }): JSX.Element {
  return <section class="empty-view"><div class="empty-glyph">⌁</div><h1>{tab.title}</h1><p>This view will appear here when its editor module is ready.</p></section>
}

function DdlView(props: { tab: TabState; conn: ConnectionConfig; services: EditorServices }): JSX.Element {
  return props.tab.kind === 'ddl'
    ? <DDLTab tab={props.tab} conn={props.conn} services={props.services} />
    : <PendingTab tab={props.tab} />
}

function ConnectionView(props: { tab: TabState; conn: ConnectionConfig; services: EditorServices }): JSX.Element {
  return props.tab.kind === 'connection'
    ? <ConnectionForm tab={props.tab} conn={props.conn} services={props.services} />
    : <PendingTab tab={props.tab} />
}

export const tabViews: Partial<Record<TabState['kind'], TabView>> = {
  console: PendingTab as TabView,
  table: PendingTab as TabView,
  ddl: DdlView,
  connection: ConnectionView
}
