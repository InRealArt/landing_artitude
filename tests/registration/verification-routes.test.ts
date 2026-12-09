import { beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  loadVerificationContext: vi.fn(), startVerification: vi.fn(), submitCode: vi.fn(),
}))
vi.mock('@/lib/registration/verification', () => h)

import { NextRequest } from 'next/server'
import { POST as state } from '@/app/api/artitude/verification/state/route'
import { POST as start } from '@/app/api/artitude/verification/start/route'
import { POST as complete } from '@/app/api/artitude/verification/complete/route'

const call = (handler: (r: NextRequest) => Promise<Response>, body: unknown, raw = false) =>
  handler(new NextRequest('http://localhost/api/artitude/verification/x', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: raw ? (body as string) : JSON.stringify(body),
  }))

const routes = [
  ['state', state, 'loadVerificationContext'],
  ['start', start, 'startVerification'],
  ['complete', complete, 'submitCode'],
] as const

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'true')
  h.loadVerificationContext.mockResolvedValue({ state: 'START', businessName: 'Atelier', maskedPhone: '+33 •• •• •• 30' })
  h.startVerification.mockResolvedValue({ outcome: 'SENT' })
  h.submitCode.mockResolvedValue({ outcome: 'COMPLETED', published: false })
})

describe.each(routes)('POST %s', (_name, handler, fn) => {
  test('drapeau désactivé : 404 sans appeler le service', async () => {
    vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'false')
    const res = await call(handler, { token: 't', pin: '123456' })
    expect(res.status).toBe(404)
    expect(h[fn]).not.toHaveBeenCalled()
  })

  test.each([['pas du JSON', 'nope', true], ['sans jeton', {}, false], ['jeton non texte', { token: 3 }, false], ['jeton trop long', { token: 'x'.repeat(201) }, false]])(
    'entrée invalide (%s) : 400',
    async (_label, body, raw) => {
      const res = await call(handler, body, raw as boolean)
      expect(res.status).toBe(400)
      expect(h[fn]).not.toHaveBeenCalled()
    },
  )

  test('erreur du service : 500 sans détail', async () => {
    h[fn].mockRejectedValue(new Error('secret detail locations/1'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await call(handler, { token: 't', pin: '123456' })
    spy.mockRestore()
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('secret')
  })
})

test('state : renvoie le contexte (téléphone masqué)', async () => {
  const res = await call(state, { token: 'tok' })
  expect(await res.json()).toEqual({ state: 'START', businessName: 'Atelier', maskedPhone: '+33 •• •• •• 30' })
  expect(h.loadVerificationContext).toHaveBeenCalledWith('tok')
})

test('start : renvoie seulement le résultat', async () => {
  expect(await (await call(start, { token: 'tok' })).json()).toEqual({ outcome: 'SENT' })
  expect(h.startVerification).toHaveBeenCalledWith('tok')
})

test('complete : exige un code texte, le transmet sans le renvoyer', async () => {
  expect((await call(complete, { token: 'tok' })).status).toBe(400)
  expect((await call(complete, { token: 'tok', pin: 123456 })).status).toBe(400)
  const res = await call(complete, { token: 'tok', pin: '123456' })
  expect(h.submitCode).toHaveBeenCalledWith('tok', '123456')
  const text = JSON.stringify(await res.json())
  expect(text).toBe('{"outcome":"COMPLETED","published":false}')
  expect(text).not.toContain('123456')
})
