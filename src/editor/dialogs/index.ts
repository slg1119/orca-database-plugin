import type { ConnectionConfig } from '../../shared/model.ts'
import { request } from '../rpc.ts'
import type { ConfirmFn, NotifyFn, WithPasswordFn } from '../services.ts'
import { dialogState, addToast, passwordCanSave } from './state.ts'
import type { AskPassword, SetPassword } from './with-password.ts'
import { runWithPassword } from './with-password.ts'

export const confirmDialog: ConfirmFn = options => new Promise(resolve => {
  dialogState.value = { kind: 'confirm', options, resolve }
})

export function passwordDialog(options: { connName: string; reason: 'needs_password' | 'auth_failed' }): Promise<{ password: string; save: boolean } | null> {
  return new Promise<{ password: string; save: boolean } | null>(resolve => {
    dialogState.value = { kind: 'password', ...options, resolve }
  })
}

export const toast: NotifyFn = (message, kind = 'info') => addToast(message, kind)

const askPassword: AskPassword = async (conn, reason) => {
  try {
    const local = await request('conn.getLocal', { connId: conn.id })
    passwordCanSave.value = local.secretsProtection === 'os-keyring'
  } catch {
    passwordCanSave.value = false
  }
  return passwordDialog({ connName: conn.name, reason })
}
const setSessionPassword: SetPassword = async (conn, password, save) => {
  await request('conn.setSessionPassword', { connId: conn.id, password, save })
}

export const withPassword: WithPasswordFn = <T>(conn: ConnectionConfig, run: () => Promise<T>) =>
  runWithPassword(conn, run, askPassword, setSessionPassword)
