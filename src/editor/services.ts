// What editor modules receive from the app shell instead of importing each other (spec §10).
// The shell (rpc.ts, dialogs/) provides the real functions; tests and the dev mock pass fakes.
import type { PluginPanelEvents, PluginRequests } from 'orca'
import '../shared/protocol.ts'
import type { ConnectionConfig } from '../shared/model.ts'

export type RequestName = keyof PluginRequests
export type RequestInput<K extends RequestName> = PluginRequests[K] extends { input: infer I } ? I : undefined
export type RequestOutput<K extends RequestName> = PluginRequests[K] extends { output: infer O } ? O : unknown

/** A worker request; rejects with `RpcError` (code from the `[code]` prefix, spec §6.4). */
export type RequestFn = <K extends RequestName>(
  name: K,
  input: RequestInput<K>,
  options?: { timeoutMs?: number; signal?: AbortSignal }
) => Promise<RequestOutput<K>>

/** Listens to a worker event; returns the unsubscribe function. */
export type OnEventFn = <K extends keyof PluginPanelEvents>(
  name: K,
  handler: (payload: PluginPanelEvents[K]) => void
) => () => void

export type NotifyFn = (message: string, kind?: 'info' | 'error') => void

export type ConfirmFn = (options: {
  title: string
  message: string
  confirmLabel: string
  danger?: boolean
}) => Promise<boolean>

/** `orca.files.saveAs`; rejects with `not_permitted` once the click's user activation has expired. */
export type SaveAsFn = (options: {
  suggestedName: string
  mimeType: string
  data: string
}) => Promise<{ status: 'saved' | 'cancelled' }>

/** Runs `run`; on `needs_password` / `auth_failed` asks for the password, sends it, and retries once. */
export type WithPasswordFn = <T>(conn: ConnectionConfig, run: () => Promise<T>) => Promise<T>

export type EditorServices = {
  request: RequestFn
  onEvent: OnEventFn
  notify: NotifyFn
  confirm: ConfirmFn
  saveAs: SaveAsFn
  withPassword: WithPasswordFn
  /** Copies text within the current user gesture (frames have no `navigator.clipboard`). */
  copyText: (text: string) => boolean
}
