import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const sharpMock = vi.hoisted(() => ({ metadata: vi.fn(), toBuffer: vi.fn() }))
vi.mock('sharp', () => ({
  default: vi.fn(() => ({
    metadata: sharpMock.metadata,
    rotate: () => ({ jpeg: () => ({ toBuffer: sharpMock.toBuffer }) }),
  })),
}))
vi.mock('@/lib/gmb-client', () => ({
  getAccessToken: vi.fn(async () => 'tok'),
  gmbFetch: vi.fn(async (url: string, init: RequestInit = {}, token?: string) =>
    fetch(url, { ...init, headers: { Authorization: `Bearer ${token ?? 'tok'}`, 'Content-Type': 'application/json', ...init.headers } }),
  ),
}))

import { TokenRefreshError } from '@/lib/gmb/token-error'
import { getAccessToken, gmbFetch } from '@/lib/gmb-client'
import {
  GmbApiError, addMedia, createLocation, fetchVerificationOptions, getLocationMetadata,
  hasVoiceOfMerchant, listVerifications, searchGoogleLocations, verifyLocation,
} from '@/lib/gmb/api'
import type { GmbLocationPayload } from '@/lib/gmb/location-payload'

const payload = { title: 'Atelier' } as GmbLocationPayload
const fetchMock = vi.fn()

function reply(status: number, body: unknown = {}, headers: Record<string, string> = {}) {
  return new Response(typeof body === 'string' ? body : body instanceof Uint8Array ? (body as unknown as BodyInit) : JSON.stringify(body), { status, headers })
}
const urls = () => fetchMock.mock.calls.map((c) => String(c[0]))
const lastUrl = () => urls().at(-1)
const bodyOf = (i: number) => JSON.parse(String(fetchMock.mock.calls[i][1].body))

beforeEach(() => {
  vi.stubEnv('GOOGLE_GMB_ACCOUNT_ID', '1')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  sharpMock.metadata.mockReset()
  sharpMock.toBuffer.mockReset()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('locations', () => {
  test('create envoie requestId et le bon hôte', async () => {
    fetchMock.mockResolvedValue(reply(200, { name: 'locations/9' }))
    await expect(createLocation(payload, 'req-1')).resolves.toEqual({ name: 'locations/9' })
    expect(lastUrl()).toBe('https://mybusinessbusinessinformation.googleapis.com/v1/accounts/1/locations?requestId=req-1')
    expect(fetchMock.mock.calls[0][1].method).toBe('POST')
  })

  test.each([[429, true], [503, true], [400, false], [403, false]])('statut %i', async (status, retryable) => {
    fetchMock.mockResolvedValue(reply(status, 'nope'))
    await expect(createLocation(payload, 'r')).rejects.toMatchObject({ status, retryable, body: 'nope' })
  })

  test('erreur réseau : réessayable', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const err = await createLocation(payload, 'r').catch((e) => e)
    expect(err).toBeInstanceOf(GmbApiError)
    expect(err.retryable).toBe(true)
  })

  test('échec OAuth (invalid_grant, 400): non réessayable, marqué auth', async () => {
    vi.mocked(gmbFetch).mockRejectedValueOnce(new TokenRefreshError(400, 'invalid_grant'))
    const err = await createLocation(payload, 'r').catch((e) => e)
    expect(err).toBeInstanceOf(GmbApiError)
    expect(err).toMatchObject({ retryable: false, auth: true, status: 401 })
  })

  test('échec OAuth (503 du serveur de jetons): réessayable, non marqué auth', async () => {
    vi.mocked(gmbFetch).mockRejectedValueOnce(new TokenRefreshError(503, 'down'))
    const err = await createLocation(payload, 'r').catch((e) => e)
    expect(err).toMatchObject({ retryable: true, auth: false })
  })

  test('échec OAuth pendant addMedia: non réessayable, marqué auth', async () => {
    sharpMock.metadata.mockResolvedValue({ format: 'jpeg', width: 800, height: 600 })
    fetchMock.mockResolvedValueOnce(reply(200, new Uint8Array(20_000).fill(1)))
    vi.mocked(getAccessToken).mockRejectedValueOnce(new TokenRefreshError(401, 'invalid_client'))
    const err = await addMedia('locations/9', { sourceUrl: 'https://r2.example/p.jpg', category: 'COVER' }).catch((e) => e)
    expect(err).toMatchObject({ retryable: false, auth: true })
  })

  test('erreur réseau pendant l\'obtention du jeton: réessayable', async () => {
    vi.mocked(gmbFetch).mockRejectedValueOnce(new TypeError('fetch failed'))
    const err = await createLocation(payload, 'r').catch((e) => e)
    expect(err).toMatchObject({ retryable: true, auth: false })
  })

  test('recherche de doublons', async () => {
    fetchMock.mockResolvedValue(reply(200, { googleLocations: [{ name: 'googleLocations/1', location: { title: 'A', storefrontAddress: { postalCode: '75001' } } }] }))
    const found = await searchGoogleLocations('A', { regionCode: 'FR', postalCode: '75001', locality: 'Paris', addressLines: ['1 rue X'] })
    expect(found).toEqual([{ title: 'A', storefrontAddress: { postalCode: '75001' } }])
    expect(lastUrl()).toBe('https://mybusinessbusinessinformation.googleapis.com/v1/googleLocations:search')
    expect(bodyOf(0).location.title).toBe('A')
  })

  test('recherche sans résultat', async () => {
    fetchMock.mockResolvedValue(reply(200, {}))
    await expect(searchGoogleLocations('A', { regionCode: 'FR', addressLines: [] })).resolves.toEqual([])
  })

  test('métadonnées', async () => {
    fetchMock.mockResolvedValue(reply(200, { metadata: { mapsUri: 'https://maps.google.com/?cid=1' } }))
    await expect(getLocationMetadata('locations/9')).resolves.toEqual({ mapsUri: 'https://maps.google.com/?cid=1' })
    expect(lastUrl()).toBe('https://mybusinessbusinessinformation.googleapis.com/v1/locations/9?readMask=metadata')
  })
})

describe('vérification', () => {
  test('verify AUTO', async () => {
    fetchMock.mockResolvedValue(reply(200, { verification: { name: 'locations/9/verifications/3', state: 'COMPLETED' } }))
    await expect(verifyLocation('locations/9', { method: 'AUTO', languageCode: 'fr' })).resolves.toEqual({
      name: 'locations/9/verifications/3',
      state: 'COMPLETED',
    })
    expect(lastUrl()).toBe('https://mybusinessverifications.googleapis.com/v1/locations/9:verify')
    expect(bodyOf(0)).toEqual({ method: 'AUTO', languageCode: 'fr' })
  })

  test('options de vérification', async () => {
    fetchMock.mockResolvedValue(reply(200, { options: [{ verificationMethod: 'AUTO' }] }))
    await expect(fetchVerificationOptions('locations/9', 'fr')).resolves.toEqual([{ verificationMethod: 'AUTO' }])
    expect(lastUrl()).toBe('https://mybusinessverifications.googleapis.com/v1/locations/9:fetchVerificationOptions')
  })

  test('liste des vérifications', async () => {
    fetchMock.mockResolvedValue(reply(200, { verifications: [{ name: 'locations/9/verifications/1', state: 'COMPLETED' }] }))
    await expect(listVerifications('locations/9')).resolves.toEqual([{ name: 'locations/9/verifications/1', state: 'COMPLETED' }])
    expect(lastUrl()).toBe('https://mybusinessverifications.googleapis.com/v1/locations/9/verifications')
    fetchMock.mockResolvedValue(reply(200, {}))
    await expect(listVerifications('locations/9')).resolves.toEqual([])
  })

  test('voice of merchant', async () => {
    fetchMock.mockResolvedValue(reply(200, { hasVoiceOfMerchant: true }))
    await expect(hasVoiceOfMerchant('locations/9')).resolves.toBe(true)
    expect(lastUrl()).toBe('https://mybusinessverifications.googleapis.com/v1/locations/9/VoiceOfMerchantState')
    fetchMock.mockResolvedValue(reply(200, {}))
    await expect(hasVoiceOfMerchant('locations/9')).resolves.toBe(false)
  })
})

describe('addMedia', () => {
  const item = { sourceUrl: 'https://r2.example/p.jpg', category: 'COVER' as const }
  const image = (size: number) => new Uint8Array(size).fill(1)

  test('envoi en 3 temps dans l’ordre', async () => {
    sharpMock.metadata.mockResolvedValue({ format: 'jpeg', width: 800, height: 600 })
    fetchMock
      .mockResolvedValueOnce(reply(200, image(20_000), { 'content-type': 'image/jpeg' }))
      .mockResolvedValueOnce(reply(200, { resourceName: 'res-1' }))
      .mockResolvedValueOnce(reply(200, {}))
      .mockResolvedValueOnce(reply(200, {}))
    await addMedia('locations/9', item)
    expect(urls()).toEqual([
      'https://r2.example/p.jpg',
      'https://mybusiness.googleapis.com/v4/accounts/1/locations/9/media:startUpload',
      'https://mybusiness.googleapis.com/upload/v1/media/res-1?upload_type=media',
      'https://mybusiness.googleapis.com/v4/accounts/1/locations/9/media',
    ])
    expect(fetchMock.mock.calls[2][1].headers['Content-Type']).toBe('image/jpeg')
    expect(bodyOf(3)).toEqual({
      mediaFormat: 'PHOTO',
      locationAssociation: { category: 'COVER' },
      dataRef: { resourceName: 'res-1' },
    })
    expect(JSON.stringify(bodyOf(3))).not.toContain('sourceUrl')
  })

  test('fichier trop léger : refusé sans appel Google', async () => {
    sharpMock.metadata.mockResolvedValue({ format: 'jpeg', width: 800, height: 600 })
    fetchMock.mockResolvedValueOnce(reply(200, image(5_000)))
    const err = await addMedia('locations/9', item).catch((e) => e)
    expect(err).toBeInstanceOf(GmbApiError)
    expect(err.retryable).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('fichier trop lourd : refusé', async () => {
    sharpMock.metadata.mockResolvedValue({ format: 'png', width: 800, height: 600 })
    fetchMock.mockResolvedValueOnce(reply(200, image(5 * 1024 * 1024 + 1)))
    await expect(addMedia('locations/9', item)).rejects.toMatchObject({ retryable: false })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('dimensions trop petites : refusé', async () => {
    sharpMock.metadata.mockResolvedValue({ format: 'jpeg', width: 249, height: 600 })
    fetchMock.mockResolvedValueOnce(reply(200, image(20_000)))
    await expect(addMedia('locations/9', item)).rejects.toMatchObject({ retryable: false })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('HEIF converti en JPEG', async () => {
    sharpMock.metadata.mockResolvedValue({ format: 'heif', width: 800, height: 600 })
    sharpMock.toBuffer.mockResolvedValue(Buffer.alloc(30_000, 2))
    fetchMock
      .mockResolvedValueOnce(reply(200, image(20_000)))
      .mockResolvedValueOnce(reply(200, { resourceName: 'res-2' }))
      .mockResolvedValueOnce(reply(200, {}))
      .mockResolvedValueOnce(reply(200, {}))
    await addMedia('locations/9', item)
    expect(sharpMock.toBuffer).toHaveBeenCalledTimes(1)
    const upload = fetchMock.mock.calls[2][1]
    expect(upload.headers['Content-Type']).toBe('image/jpeg')
    expect(upload.body.length).toBe(30_000)
  })

  test('refus 4xx de Google : non réessayable', async () => {
    sharpMock.metadata.mockResolvedValue({ format: 'jpeg', width: 800, height: 600 })
    fetchMock
      .mockResolvedValueOnce(reply(200, image(20_000)))
      .mockResolvedValueOnce(reply(200, { resourceName: 'res-1' }))
      .mockResolvedValueOnce(reply(200, {}))
      .mockResolvedValueOnce(reply(400, 'bad photo'))
    await expect(addMedia('locations/9', item)).rejects.toMatchObject({ status: 400, retryable: false })
  })

  test('5xx de Google : réessayable', async () => {
    sharpMock.metadata.mockResolvedValue({ format: 'jpeg', width: 800, height: 600 })
    fetchMock
      .mockResolvedValueOnce(reply(200, image(20_000)))
      .mockResolvedValueOnce(reply(503, 'down'))
    await expect(addMedia('locations/9', item)).rejects.toMatchObject({ status: 503, retryable: true })
  })
})
