import { useState } from 'react'

import { BASE, errorText, send } from './http.js'

/** Asks this server again for Multihelm's admin access; `asked` once the request is made. */
export function AskAgain({ asked }: { asked: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ask = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await send(`${BASE}/own-access`, 'POST')
      asked()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button type="button" className="button" disabled={busy} onClick={() => void ask()}>
        {busy ? 'Asking…' : 'Ask again'}
      </button>
      {error && <small className="help tone-text-danger">{error}</small>}
    </>
  )
}
