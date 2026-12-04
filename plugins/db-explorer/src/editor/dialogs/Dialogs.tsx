import { useState } from 'preact/hooks'
import { dialogState, passwordCanSave, toastItems } from './state.ts'

export function Dialogs() {
  const current = dialogState.value
  const [password, setPassword] = useState('')
  const [save, setSave] = useState(true)
  const finish = () => { setPassword(''); setSave(true) }
  return <>
    {current?.kind === 'confirm' && <div class="modal-backdrop" role="presentation">
      <section class="modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <h2 id="confirm-title">{current.options.title}</h2>
        <p>{current.options.message}</p>
        <div class="modal-actions">
          <button onClick={() => { current.resolve(false); dialogState.value = null }}>Cancel</button>
          <button class={current.options.danger ? 'danger' : 'primary'} onClick={() => { current.resolve(true); dialogState.value = null }}>{current.options.confirmLabel}</button>
        </div>
      </section>
    </div>}
    {current?.kind === 'password' && <div class="modal-backdrop" role="presentation">
      <section class="modal" role="dialog" aria-modal="true" aria-labelledby="password-title">
        <form onSubmit={event => {
          event.preventDefault()
          current.resolve(password ? { password, save: passwordCanSave.value && save } : null)
          dialogState.value = null
          finish()
        }}>
        <h2 id="password-title">Password for {current.connName}</h2>
        <p>{current.reason === 'auth_failed' ? 'Authentication failed. Try another password.' : 'This connection needs a password.'}</p>
        <label>Password<input autoFocus type="password" value={password} onInput={event => setPassword((event.currentTarget as HTMLInputElement).value)} /></label>
        {passwordCanSave.value
          ? <label class="check-label"><input type="checkbox" checked={save} onChange={event => setSave((event.currentTarget as HTMLInputElement).checked)} /> Save in keychain</label>
          : <p class="callout warning">Keychain protection is unavailable. This password will stay in worker memory only.</p>}
        <div class="modal-actions">
          <button type="button" onClick={() => { current.resolve(null); dialogState.value = null; finish() }}>Cancel</button>
          <button class="primary" type="submit" disabled={!password}>Continue</button>
        </div>
        </form>
      </section>
    </div>}
    <div class="toast-stack" aria-live="polite" aria-relevant="additions">
      {toastItems.value.map(item => <div class={`toast ${item.kind}`} key={item.id} role={item.kind === 'error' ? 'alert' : 'status'}>{item.message}</div>)}
    </div>
  </>
}
