'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** Fenêtre plein écran pour la carte. Montée uniquement côté navigateur (ouverte par un clic). */
export default function MapModal({
  title,
  closeLabel,
  onClose,
  children,
}: {
  title: string
  closeLabel: string
  onClose: () => void
  children: ReactNode
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose })

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialogRef.current?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return onCloseRef.current()
      if (e.key !== 'Tab' || !dialogRef.current) return
      // Le clavier reste dans la fenêtre
      const focusable = dialogRef.current.querySelectorAll<HTMLElement>('a[href], button, [tabindex="0"]')
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first?.focus()
      }
    }
    document.addEventListener('keydown', onKey)

    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
      opener?.focus({ preventScroll: true })
    }
  }, [])

  return createPortal(
    <div
      className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/80 p-3 sm:p-8"
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="flex flex-col w-full h-full max-w-6xl border border-white/10 shadow-2xl outline-none"
      >
        <div className="bg-[#1a1a1a] px-6 py-4 border-b border-white/10 flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-widest text-white/50 font-semibold font-display">{title}</span>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="w-8 h-8 flex items-center justify-center text-white/70 hover:text-white text-lg leading-none"
          >
            ✕
          </button>
        </div>
        <div className="relative flex-1 min-h-0 bg-[#1a1a1a]">{children}</div>
      </div>
    </div>,
    document.body,
  )
}
