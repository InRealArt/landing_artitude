'use client'

import { useState } from 'react'
import Button from '@/components/ui/Button'
import type { Dictionary } from '@/lib/dictionaries'

type Texts = Dictionary['registration']['confirm']
type View = 'ready' | 'pending' | 'CONFIRMED' | 'NEEDS_REVIEW' | 'ALREADY_DONE' | 'EXPIRED' | 'INVALID' | 'error' | 'resent'

export default function ConfirmRegistration({ dict, token }: { dict: Texts; token: string }) {
  const [view, setView] = useState<View>(token ? 'ready' : 'INVALID')
  const [email, setEmail] = useState('')

  const confirm = async () => {
    setView('pending')
    try {
      const res = await fetch('/api/artitude/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      const data = (await res.json()) as { outcome?: View }
      setView(res.ok && data.outcome ? data.outcome : 'error')
    } catch {
      setView('error')
    }
  }

  const resend = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      await fetch('/api/artitude/resend-confirmation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      })
    } catch {
      // réponse volontairement identique
    }
    setView('resent')
  }

  const message: Partial<Record<View, string>> = {
    CONFIRMED: dict.success,
    NEEDS_REVIEW: dict.needsReview,
    ALREADY_DONE: dict.alreadyDone,
    INVALID: dict.invalid,
    error: dict.error,
    resent: dict.resendSent,
  }

  return (
    <div className="max-w-xl mx-auto px-6 py-28 text-center">
      <h1 className="font-serif text-3xl sm:text-4xl font-light mb-6">{dict.title}</h1>
      <div className="w-12 h-[1px] bg-current mx-auto mb-8 opacity-60" />

      {(view === 'ready' || view === 'pending') && (
        <>
          <p className="font-sans text-base mb-8">{dict.intro}</p>
          <Button variant="cta" onClick={confirm}>
            {view === 'pending' ? dict.pending : dict.button}
          </Button>
        </>
      )}

      {message[view] && (
        <p role="status" className="font-sans text-base">{message[view]}</p>
      )}

      {view === 'error' && (
        <div className="mt-8">
          <Button variant="cta" onClick={confirm}>{dict.button}</Button>
        </div>
      )}

      {(view === 'EXPIRED' || view === 'INVALID') && (
        <form onSubmit={resend} className="mt-8 flex flex-col gap-4 items-center">
          <p className="font-sans text-base">{view === 'EXPIRED' ? dict.expired : dict.resendHelp}</p>
          <label className="w-full text-left font-sans text-sm">
            {dict.emailLabel}
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-2 w-full border border-current/30 bg-transparent px-4 py-3"
            />
          </label>
          <Button variant="cta" type="submit">{dict.resend}</Button>
        </form>
      )}
    </div>
  )
}
