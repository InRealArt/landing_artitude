'use client'

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import Script from 'next/script'

type TurnstileApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string
  reset: (widgetId?: string) => void
  remove: (widgetId?: string) => void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

export type TurnstileHandle = { reset: () => void }

type Props = {
  siteKey: string
  onToken: (token: string) => void
  onExpire: () => void
  lang: string
}

/**
 * Widget Cloudflare Turnstile en rendu explicite (script chargé via next/script, aucune dépendance).
 * Le script n'est chargé que lorsque ce composant est monté (nouveau flux uniquement).
 */
const TurnstileWidget = forwardRef<TurnstileHandle, Props>(function TurnstileWidget(
  { siteKey, onToken, onExpire, lang },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null)
  const widgetIdRef = useRef<string | null>(null)
  const [scriptReady, setScriptReady] = useState(false)

  // Callbacks via refs : le widget n'est rendu qu'une fois, sans se réinitialiser à chaque rendu parent.
  const onTokenRef = useRef(onToken)
  const onExpireRef = useRef(onExpire)
  useEffect(() => { onTokenRef.current = onToken; onExpireRef.current = onExpire })

  useImperativeHandle(ref, () => ({
    reset: () => {
      if (widgetIdRef.current && window.turnstile) window.turnstile.reset(widgetIdRef.current)
    },
  }))

  // Le script peut déjà être chargé (widget remonté après un changement d'étape).
  useEffect(() => { if (window.turnstile) setScriptReady(true) }, [])

  const handleReady = useCallback(() => setScriptReady(true), [])

  useEffect(() => {
    const el = containerRef.current
    if (!scriptReady || !el || !window.turnstile || widgetIdRef.current) return
    widgetIdRef.current = window.turnstile.render(el, {
      sitekey: siteKey,
      language: lang === 'en' ? 'en' : 'fr',
      theme: 'light',
      // Le format « normal » fait 300 px : « compact » évite le débordement sur petits écrans.
      size: el.clientWidth > 0 && el.clientWidth < 300 ? 'compact' : 'normal',
      callback: (token: string) => onTokenRef.current(token),
      'expired-callback': () => onExpireRef.current(),
      'timeout-callback': () => onExpireRef.current(),
      'error-callback': () => onExpireRef.current(),
    })
  }, [scriptReady, siteKey, lang])

  useEffect(() => () => {
    if (widgetIdRef.current && window.turnstile) window.turnstile.remove(widgetIdRef.current)
    widgetIdRef.current = null
    onExpireRef.current()
  }, [])

  return (
    <>
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        strategy="afterInteractive"
        onReady={handleReady}
      />
      <div ref={containerRef} className="flex justify-center max-w-full overflow-hidden" />
    </>
  )
})

export default TurnstileWidget
