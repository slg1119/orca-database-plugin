import type { OrcaWorkerApi } from 'orca/worker'
import type { DriverId, LocalOverrides, SecretsProtection } from '../shared/model.ts'

const secretNames = ['password', 'ssh-password', 'ssh-passphrase'] as const
type SecretName = typeof secretNames[number]
type SecretInput = { password?: string | null; sshPassword?: string | null; sshPassphrase?: string | null }
type SecretValues = Record<SecretName, string | null>

function secretKey(connId: string, name: SecretName): string {
  return `conn:${connId}:${name}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function sanitizeLocalOverrides(value: unknown): LocalOverrides {
  if (!isRecord(value)) return {}
  const local: LocalOverrides = {}
  if (typeof value.user === 'string') local.user = value.user

  if (isRecord(value.tls)) {
    const tls: NonNullable<LocalOverrides['tls']> = {}
    if (typeof value.tls.caFile === 'string' || value.tls.caFile === null) tls.caFile = value.tls.caFile
    if (typeof value.tls.walletDir === 'string' || value.tls.walletDir === null) tls.walletDir = value.tls.walletDir
    if (Object.keys(tls).length) local.tls = tls
  }

  if (isRecord(value.ssh)) {
    const ssh: NonNullable<LocalOverrides['ssh']> = {}
    if (typeof value.ssh.user === 'string') ssh.user = value.ssh.user
    if (value.ssh.auth === 'agent' || value.ssh.auth === 'key' || value.ssh.auth === 'password') ssh.auth = value.ssh.auth
    if (typeof value.ssh.keyFile === 'string' || value.ssh.keyFile === null) ssh.keyFile = value.ssh.keyFile
    if (Object.keys(ssh).length) local.ssh = ssh
  }

  return local
}

export type CredentialStore = ReturnType<typeof createCredentials>

export function createCredentials(orca: OrcaWorkerApi) {
  const sessionSecrets = new Map<string, string>()

  async function secretsProtection(): Promise<SecretsProtection> {
    try {
      if (!orca.host.has('secrets.protection')) return 'unavailable'
      const result = await orca.host.call('secrets.protection', {})
      return result.status === 'os-keyring' ? 'os-keyring' : 'unavailable'
    } catch {
      return 'unavailable'
    }
  }

  async function getSecret(connId: string, name: SecretName): Promise<string | null> {
    const key = secretKey(connId, name)
    if (sessionSecrets.has(key)) return sessionSecrets.get(key) ?? null
    try {
      return await orca.secrets.get(key)
    } catch {
      return null
    }
  }

  async function setSecret(connId: string, name: SecretName, value: string, save: boolean): Promise<void> {
    const key = secretKey(connId, name)
    if (!save || await secretsProtection() === 'unavailable') {
      sessionSecrets.set(key, value)
      return
    }
    sessionSecrets.delete(key)
    await orca.secrets.set(key, value)
  }

  async function deleteSecret(connId: string, name: SecretName): Promise<void> {
    const key = secretKey(connId, name)
    sessionSecrets.delete(key)
    await orca.secrets.delete(key)
  }

  async function getLocal(connId: string): Promise<LocalOverrides> {
    const value = await orca.storage.get(`conn:${connId}:local`)
    return isRecord(value) ? value as LocalOverrides : {}
  }

  async function saveLocal(connId: string, local: unknown, secrets: SecretInput = {}): Promise<void> {
    await orca.storage.set(`conn:${connId}:local`, sanitizeLocalOverrides(local))
    const values: Partial<Record<SecretName, string | null | undefined>> = {
      password: secrets.password,
      'ssh-password': secrets.sshPassword,
      'ssh-passphrase': secrets.sshPassphrase
    }
    for (const name of secretNames) {
      const value = values[name]
      if (value === undefined) continue
      if (value === null) await deleteSecret(connId, name)
      else await setSecret(connId, name, value, true)
    }
  }

  async function forget(connId: string): Promise<void> {
    const keys = await orca.storage.keys()
    const storageKeys = new Set([`conn:${connId}:local`, `consoles:${connId}`, `history:${connId}`])
    for (const key of keys) if (storageKeys.has(key)) await orca.storage.delete(key)
    for (const name of secretNames) {
      sessionSecrets.delete(secretKey(connId, name))
      try { await orca.secrets.delete(secretKey(connId, name)) } catch { /* unavailable secrets are already absent */ }
    }
  }

  async function getSecrets(connId: string): Promise<SecretValues> {
    const [password, sshPassword, sshPassphrase] = await Promise.all([
      getSecret(connId, 'password'), getSecret(connId, 'ssh-password'), getSecret(connId, 'ssh-passphrase')
    ])
    return { password, 'ssh-password': sshPassword, 'ssh-passphrase': sshPassphrase }
  }

  function clearSessionSecrets(connId: string): void {
    for (const name of secretNames) sessionSecrets.delete(secretKey(connId, name))
  }

  return { getLocal, saveLocal, getSecret, setSecret, deleteSecret, getSecrets, secretsProtection, forget, clearSessionSecrets }
}

export type { SecretName, SecretValues }
