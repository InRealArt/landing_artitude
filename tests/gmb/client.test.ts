import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { TokenRefreshError } from '@/lib/gmb/token-error'
import { getAccessToken } from '@/lib/gmb-client'

const fetchMock = vi.fn()
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
})
afterEach(() => vi.unstubAllGlobals())

test('refus du serveur de jetons (invalid_grant): TokenRefreshError non réessayable', async () => {
  fetchMock.mockResolvedValue(new Response('{"error":"invalid_grant"}', { status: 400 }))
  const err = await getAccessToken().catch((e) => e)
  expect(err).toBeInstanceOf(TokenRefreshError)
  expect(err).toBeInstanceOf(Error)
  expect(err).toMatchObject({ status: 400, retryable: false })
})

test('503 du serveur de jetons: TokenRefreshError réessayable', async () => {
  fetchMock.mockResolvedValue(new Response('x', { status: 503 }))
  await expect(getAccessToken()).rejects.toMatchObject({ status: 503, retryable: true })
})

test('jeton obtenu', async () => {
  fetchMock.mockResolvedValue(new Response('{"access_token":"tok"}', { status: 200 }))
  await expect(getAccessToken()).resolves.toBe('tok')
})
