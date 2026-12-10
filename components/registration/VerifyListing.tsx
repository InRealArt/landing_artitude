'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '@/components/ui/Button'
import type { Dictionary } from '@/lib/dictionaries'

type Texts = Dictionary['registration']['verification']
type Screen = 'loading' | 'START' | 'ENTER_CODE' | 'LOAD_ERROR' | 'SUCCESS' | 'SUCCESS_AUTO' | 'SUCCESS_PUBLISHED' | 'DONE' | 'IN_REVIEW' | 'EXPIRED' | 'INVALID' | 'TOO_MANY' | 'NO_SMS'
type Notice = 'wrongCode' | 'badFormat' | 'resent' | 'error' | null

async function post<T>(url: string, body: Record<string, unknown>): Promise<T | null> {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    return null
  }
}

export default function VerifyListing({ dict, token, contactEmail }: { dict: Texts; token: string; contactEmail: string }) {
  const [screen, setScreen] = useState<Screen>(token ? 'loading' : 'INVALID')
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice>(null)
  // Garde synchrone : ignore les clics tant qu'une requête est en cours (un double clic enverrait deux SMS).
  const inFlight = useRef(false)

  const load = useCallback(async () => {
    const data = await post<{ state: Screen; maskedPhone?: string }>('/api/artitude/verification/state', { token })
    // Erreur réseau ou 500 : message « réessayez », distinct d'un lien invalide.
    if (!data) {
      setScreen('LOAD_ERROR')
      return
    }
    setPhone(data.maskedPhone ?? '')
    setScreen(data.state)
  }, [token])

  useEffect(() => {
    if (!token) return
    void load()
  }, [token, load])

  const fill = (text: string) => text.replace('{phone}', phone).replace('{email}', contactEmail)

  const sendSms = async (resend: boolean) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setNotice(null)
    const data = await post<{ outcome: string }>('/api/artitude/verification/start', { token })
    inFlight.current = false
    setBusy(false)
    switch (data?.outcome) {
      case 'SENT':
        setScreen('ENTER_CODE')
        if (resend) setNotice('resent')
        break
      case 'AUTO_STARTED':
        setScreen('SUCCESS_AUTO')
        break
      case 'NO_SMS_OPTION':
        setScreen('NO_SMS')
        break
      case 'TOO_MANY_ATTEMPTS':
        setScreen('TOO_MANY')
        break
      case 'EXPIRED':
      case 'INVALID':
      case 'IN_REVIEW':
      case 'ALREADY_DONE':
        setScreen(data.outcome === 'ALREADY_DONE' ? 'DONE' : data.outcome)
        break
      default:
        setNotice('error')
    }
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const pin = code.trim()
    if (inFlight.current) return
    if (!/^\d{6}$/.test(pin)) {
      setNotice('badFormat')
      return
    }
    inFlight.current = true
    setBusy(true)
    setNotice(null)
    const data = await post<{ outcome: string; published?: boolean }>('/api/artitude/verification/complete', { token, pin })
    inFlight.current = false
    setBusy(false)
    setCode('')
    switch (data?.outcome) {
      case 'COMPLETED':
        setScreen(data.published ? 'SUCCESS_PUBLISHED' : 'SUCCESS')
        break
      case 'WRONG_CODE':
        setNotice('wrongCode')
        break
      case 'INVALID_CODE_FORMAT':
        setNotice('badFormat')
        break
      case 'TOO_MANY_ATTEMPTS':
        setScreen('TOO_MANY')
        break
      case 'EXPIRED':
      case 'INVALID':
      case 'IN_REVIEW':
        setScreen(data.outcome)
        break
      case 'ALREADY_DONE':
        setScreen('DONE')
        break
      case 'NOT_STARTED':
        setScreen('START')
        break
      default:
        setNotice('error')
    }
  }

  const final: Partial<Record<Screen, string>> = {
    SUCCESS: dict.success,
    SUCCESS_AUTO: dict.successAuto,
    IN_REVIEW: dict.inReview,
    SUCCESS_PUBLISHED: dict.successPublished,
    DONE: dict.done,
    EXPIRED: dict.expired,
    INVALID: dict.invalid,
    TOO_MANY: dict.tooMany,
    NO_SMS: dict.noSms,
  }
  const noticeText: Record<Exclude<Notice, null>, string> = {
    wrongCode: dict.wrongCode,
    badFormat: dict.badFormat,
    resent: dict.resent,
    error: dict.error,
  }

  return (
    <div className="max-w-xl mx-auto px-6 py-28 text-center">
      <h1 className="font-serif text-3xl sm:text-4xl font-light mb-6">{dict.title}</h1>
      <div className="w-12 h-[1px] bg-current mx-auto mb-8 opacity-60" />

      {screen === 'loading' && <p role="status" className="font-sans text-base">{dict.loading}</p>}

      {screen === 'LOAD_ERROR' && (
        <>
          <p role="status" className="font-sans text-base mb-8">{dict.error}</p>
          <Button variant="cta" onClick={() => { setScreen('loading'); void load() }}>{dict.retry}</Button>
        </>
      )}

      {screen === 'START' && (
        <>
          <p className="font-sans text-base mb-8">{fill(dict.startIntro)}</p>
          <Button variant="cta" onClick={() => void sendSms(false)}>
            {busy ? dict.sending : dict.sendButton}
          </Button>
        </>
      )}

      {screen === 'ENTER_CODE' && (
        <form onSubmit={submit} className="flex flex-col gap-4 items-center" noValidate>
          <p className="font-sans text-base">{fill(dict.enterIntro)}</p>
          <label className="w-full text-left font-sans text-sm">
            {dict.codeLabel}
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              aria-describedby="verification-notice"
              className="mt-2 w-full border border-current/30 bg-transparent px-4 py-3 text-center tracking-[0.5em] text-xl"
            />
          </label>
          <Button variant="cta" type="submit">
            {busy ? dict.submitting : dict.submit}
          </Button>
          <button type="button" onClick={() => void sendSms(true)} disabled={busy} className="font-sans text-sm underline">
            {dict.resend}
          </button>
        </form>
      )}

      {final[screen] && <p role="status" className="font-sans text-base">{fill(final[screen]!)}</p>}

      {screen === 'NO_SMS' && (
        <div className="mt-8">
          <Button variant="cta" onClick={() => setScreen('START')}>{dict.retry}</Button>
        </div>
      )}

      <p id="verification-notice" role="alert" aria-live="assertive" className="font-sans text-sm mt-6 min-h-5">
        {notice ? noticeText[notice] : ''}
      </p>
    </div>
  )
}
