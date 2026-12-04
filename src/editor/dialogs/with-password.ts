import type { ConnectionConfig } from '../../shared/model.ts'

export type PasswordAnswer = { password: string; save: boolean } | null
export type AskPassword = (conn: ConnectionConfig, reason: 'needs_password' | 'auth_failed') => Promise<PasswordAnswer>
export type SetPassword = (conn: ConnectionConfig, password: string, save: boolean) => Promise<void>

function isPasswordError(error: unknown): error is { code: string } {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'needs_password' || code === 'auth_failed'
}

export async function runWithPassword<T>(
  conn: ConnectionConfig,
  run: () => Promise<T>,
  ask: AskPassword,
  setPassword: SetPassword
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!isPasswordError(error)) throw error
    const answer = await ask(conn, error.code as 'needs_password' | 'auth_failed')
    if (!answer) throw error
    await setPassword(conn, answer.password, answer.save)
    return run()
  }
}
