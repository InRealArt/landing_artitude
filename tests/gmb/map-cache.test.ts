import { beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({ list: vi.fn(), photo: vi.fn(), geocode: vi.fn(), store: new Map<string, unknown>() }))

// Comme Next : le résultat est mémorisé par clé et arguments ; un échec ne l'est pas.
vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => Promise<unknown>, key: string[]) => async (...args: unknown[]) => {
    const id = JSON.stringify([key, args])
    if (!h.store.has(id)) h.store.set(id, await fn(...args))
    return h.store.get(id)
  },
}))
vi.mock('@/lib/gmb/api', () => ({ listAccountListings: h.list, getListingPhoto: h.photo }))
vi.mock('@/lib/geocode', () => ({ geocode: h.geocode }))

import { getGoogleMapListings } from '@/lib/gmb/map-cache'

const listing = (id: string, street: string) => ({
  name: 'locations/' + id,
  account: 'accounts/1',
  title: 'Artiste ' + id,
  storefrontAddress: { addressLines: [street], postalCode: '75001', locality: 'Paris' },
  metadata: { hasVoiceOfMerchant: true },
})

const run = async () => {
  const result = getGoogleMapListings()
  await vi.runAllTimersAsync()
  return (await result).map((l) => l.locationName)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  h.store.clear()
  h.list.mockResolvedValue([listing('1', '1 rue A'), listing('2', '2 rue B')])
  h.photo.mockResolvedValue(undefined)
})

describe('getGoogleMapListings', () => {
  test('une adresse non localisée est retentée au passage suivant, les autres restent mémorisées', async () => {
    h.geocode.mockResolvedValueOnce({ lat: 1, lng: 2 }).mockResolvedValueOnce(null).mockResolvedValue({ lat: 3, lng: 4 })
    expect(await run()).toEqual(['locations/1'])
    expect(await run()).toEqual(['locations/1', 'locations/2'])
    expect(h.geocode).toHaveBeenCalledTimes(3)
    await run()
    expect(h.geocode).toHaveBeenCalledTimes(3)
    expect(h.list).toHaveBeenCalledTimes(1)
  })
})
