import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { verifyTurnstile } from '@/lib/turnstile'

const fetchMock = vi.fn()
beforeEach(() => {
  vi.stubEnv('TURNSTILE_SECRET_KEY', 'secret')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

test('turnstile refusé', async () => {
  fetchMock.mockResolvedValue(json({ success: false, 'error-codes': ['timeout-or-duplicate'] }))
  await expect(verifyTurnstile('t')).resolves.toBe(false)
})

test('turnstile accepté, avec secret, jeton et IP', async () => {
  fetchMock.mockResolvedValue(json({ success: true }))
  await expect(verifyTurnstile('t', '1.2.3.4')).resolves.toBe(true)
  expect(fetchMock.mock.calls[0][0]).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')
  const body = fetchMock.mock.calls[0][1].body as URLSearchParams
  expect(body.get('secret')).toBe('secret')
  expect(body.get('response')).toBe('t')
  expect(body.get('remoteip')).toBe('1.2.3.4')
})

test('jeton vide, erreur HTTP ou réseau : refusé', async () => {
  await expect(verifyTurnstile('')).resolves.toBe(false)
  expect(fetchMock).not.toHaveBeenCalled()
  fetchMock.mockResolvedValue(json({}, 500))
  await expect(verifyTurnstile('t')).resolves.toBe(false)
  fetchMock.mockRejectedValue(new Error('down'))
  await expect(verifyTurnstile('t')).resolves.toBe(false)
})
