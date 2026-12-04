import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import net from 'node:net'
import { homedir } from 'node:os'
import path from 'node:path'
import type { Client as SshClient, ConnectConfig } from 'ssh2'
import type { SshAuth } from '../shared/model.ts'
import { appError } from '../shared/protocol.ts'

export type TunnelSpec = {
  sshHost: string
  sshPort: number
  user: string
  auth: SshAuth
  keyFile?: string
  password?: string
  passphrase?: string
  dstHost: string
  dstPort: number
  onHostKey(fingerprint: string): Promise<void>
}

export type Tunnel = { localPort: number; close(): Promise<void> }

function expandHome(file: string): string {
  if (file === '~') return homedir()
  if (file.startsWith('~/')) return path.join(homedir(), file.slice(2))
  return file
}

function fingerprint(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^\[ssh\]\s*/, '')
}

function sshError(stage: 'connect' | 'auth' | 'forward' | 'host-key', error: unknown): Error & { code: string } {
  return appError('ssh', `${stage}: ${errorText(error)}`)
}

function authOptions(spec: TunnelSpec): { agent?: string; privateKey?: Buffer; password?: string; passphrase?: string } {
  switch (spec.auth) {
    case 'agent': {
      const agent = process.env.SSH_AUTH_SOCK
      if (!agent) throw sshError('auth', new Error('SSH_AUTH_SOCK is not set'))
      return { agent }
    }
    case 'password':
      if (spec.password === undefined) throw sshError('auth', new Error('SSH password is missing'))
      return { password: spec.password }
    case 'key': {
      if (!spec.keyFile) throw sshError('auth', new Error('SSH key file is not set'))
      return {}
    }
  }
}

async function connectionConfig(
  spec: TunnelSpec,
  expectedFingerprint: string | undefined,
  onFingerprint: (value: string) => void
): Promise<ConnectConfig> {
  const auth = authOptions(spec)
  if (spec.auth === 'key') {
    try {
      auth.privateKey = await readFile(expandHome(spec.keyFile!))
    } catch (error) {
      throw sshError('auth', error)
    }
    if (spec.passphrase !== undefined) auth.passphrase = spec.passphrase
  }
  return {
    host: spec.sshHost,
    port: spec.sshPort,
    username: spec.user,
    readyTimeout: 10_000,
    ...auth,
    hostVerifier(key: Buffer): boolean {
      const actual = fingerprint(key)
      onFingerprint(actual)
      if (expectedFingerprint === undefined) return false
      return actual === expectedFingerprint
    }
  }
}

type ProbeResult = { kind: 'ready'; client: SshClient } | { kind: 'unverified'; fingerprint: string }
type Ssh2Module = typeof import('ssh2') & { default?: typeof import('ssh2') }

async function probe(spec: TunnelSpec, expectedFingerprint?: string): Promise<ProbeResult> {
  let seenFingerprint: string | undefined
  const config = await connectionConfig(spec, expectedFingerprint, value => { seenFingerprint = value })
  const mod = await import('ssh2') as Ssh2Module
  const Client = mod.Client ?? mod.default?.Client
  if (!Client) throw sshError('connect', new Error('ssh2 Client export is unavailable'))
  const client = new Client()
  return new Promise((resolve, reject) => {
    let stage: 'connect' | 'auth' = 'connect'
    let settled = false
    const timeout = setTimeout(() => finishError(sshError(stage, new Error('handshake timed out after 10 seconds'))), 10_000)
    const finishError = (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      client.end()
      if (expectedFingerprint === undefined && seenFingerprint) {
        resolve({ kind: 'unverified', fingerprint: seenFingerprint })
      } else if (expectedFingerprint !== undefined && seenFingerprint && seenFingerprint !== expectedFingerprint) {
        reject(sshError('host-key', new Error('host key changed')))
      } else {
        reject(error)
      }
    }
    client.once('handshake', () => { stage = 'auth' })
    client.once('ready', () => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      resolve({ kind: 'ready', client })
    })
    client.once('error', finishError)
    try {
      client.connect(config)
    } catch (error) {
      finishError(sshError(stage, error))
    }
  })
}

export async function openTunnel(spec: TunnelSpec): Promise<Tunnel> {
  if (!spec.sshHost || !Number.isInteger(spec.sshPort) || spec.sshPort < 1 || spec.sshPort > 65_535) {
    throw sshError('connect', new Error('Invalid SSH host or port'))
  }
  if (!spec.user) throw sshError('auth', new Error('SSH user is not set'))

  let activeClient: SshClient | undefined
  const server = net.createServer(socket => {
    const client = activeClient
    if (!client) {
      socket.destroy()
      return
    }
    try {
      client.forwardOut(
        socket.remoteAddress ?? '127.0.0.1',
        socket.remotePort ?? 0,
        spec.dstHost,
        spec.dstPort,
        (error, stream) => {
          if (error || !stream) {
            socket.destroy(sshError('forward', error ?? new Error('SSH forwarding failed')))
            return
          }
          stream.once('error', (error: Error) => socket.destroy(sshError('forward', error)))
          socket.once('error', () => stream.destroy())
          socket.pipe(stream).pipe(socket)
        }
      )
    } catch (error) {
      socket.destroy(sshError('forward', error))
    }
  })

  let serverListening = false
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(sshError('forward', new Error('local listener timed out'))), 10_000)
      server.once('error', error => {
        clearTimeout(timeout)
        reject(sshError('forward', error))
      })
      server.listen({ host: '127.0.0.1', port: 0 }, () => {
        clearTimeout(timeout)
        serverListening = true
        resolve()
      })
    })

    const first = await probe(spec)
    if (first.kind === 'unverified') {
      try {
        await spec.onHostKey(first.fingerprint)
      } catch (error) {
        throw sshError('host-key', error)
      }
      const trusted = await probe(spec, first.fingerprint)
      if (trusted.kind !== 'ready') throw sshError('host-key', new Error('host key changed during connection'))
      activeClient = trusted.client
    } else {
      activeClient = first.client
    }

    let closed = false
    const localAddress = server.address()
    if (!localAddress || typeof localAddress === 'string') throw sshError('forward', new Error('Local listener did not bind'))
    return {
      localPort: localAddress.port,
      close: async () => {
        if (closed) return
        closed = true
        const client = activeClient
        activeClient = undefined
        if (client) client.end()
        if (serverListening) {
          await new Promise<void>(resolve => server.close(() => resolve()))
          serverListening = false
        }
      }
    }
  } catch (error) {
    if (activeClient) activeClient.end()
    if (serverListening) await new Promise<void>(resolve => server.close(() => resolve()))
    if ((error as { code?: string } | null)?.code === 'action_failed') throw error
    throw sshError('connect', error)
  }
}
