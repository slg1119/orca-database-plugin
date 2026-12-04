import type { LocalOverrides } from '../../shared/model.ts'
import { appError } from '../../shared/protocol.ts'
import type { WorkerContext } from './context.ts'
import { requireConn } from './context.ts'

function requireConnId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw appError('invalid', 'Connection id is required')
  return value
}

export function registerConnHandlers(context: WorkerContext): void {
  const { orca, credentials, sessions } = context
  orca.panels.handle('conn.test', async input => {
    const conn = requireConn(input?.conn)
    const started = Date.now()
    const opened = await sessions.openTransient(conn)
    try {
      return { serverVersion: opened.session.serverVersion, latencyMs: Math.max(0, Date.now() - started) }
    } finally {
      await opened.session.close()
    }
  })

  orca.panels.handle('conn.getLocal', async input => {
    const connId = requireConnId(input?.connId)
    const [local, secrets, secretsProtection] = await Promise.all([
      credentials.getLocal(connId), credentials.getSecrets(connId), credentials.secretsProtection()
    ])
    return {
      local,
      hasPassword: secrets.password !== null,
      hasSshPassword: secrets['ssh-password'] !== null,
      hasSshPassphrase: secrets['ssh-passphrase'] !== null,
      secretsProtection
    }
  })

  orca.panels.handle('conn.saveLocal', async input => {
    const connId = requireConnId(input?.connId)
    if (!input.local || typeof input.local !== 'object' || Array.isArray(input.local)) throw appError('invalid', 'Local settings are required')
    await credentials.saveLocal(connId, input.local as LocalOverrides, input.secrets)
    await sessions.disconnect(connId)
    return null
  })

  orca.panels.handle('conn.setSessionPassword', async input => {
    const connId = requireConnId(input?.connId)
    if (typeof input.password !== 'string') throw appError('invalid', 'Password is required')
    await credentials.setSecret(connId, 'password', input.password, Boolean(input.save))
    return null
  })

  orca.panels.handle('conn.forget', async input => {
    const connId = requireConnId(input?.connId)
    await sessions.disconnect(connId)
    await credentials.forget(connId)
    return null
  })

  orca.panels.handle('conn.disconnect', async input => {
    await sessions.disconnect(requireConnId(input?.connId))
    return null
  })
}
