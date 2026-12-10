import { beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({ gmbFetch: vi.fn() }))
vi.mock('@/lib/gmb-client', () => ({ gmbFetch: h.gmbFetch, getAccessToken: vi.fn(async () => 't') }))

import { getListingPhoto, listAccountListings } from '@/lib/gmb/api'

const json = (body: unknown) => new Response(JSON.stringify(body))

beforeEach(() => {
  h.gmbFetch.mockReset()
})

describe('listAccountListings', () => {
  test('lit tous les comptes accessibles, avec pagination et sans répéter une fiche', async () => {
    h.gmbFetch.mockResolvedValueOnce(json({ accounts: [{ name: 'accounts/42' }, { name: 'accounts/7' }] }))
    h.gmbFetch.mockResolvedValueOnce(json({ locations: [{ name: 'locations/1' }], nextPageToken: 'p2' }))
    h.gmbFetch.mockResolvedValueOnce(json({ locations: [{ name: 'locations/2' }] }))
    h.gmbFetch.mockResolvedValueOnce(json({ locations: [{ name: 'locations/2' }, { name: 'locations/3' }] }))
    expect((await listAccountListings()).map((l) => [l.name, l.account])).toEqual([
      ['locations/1', 'accounts/42'],
      ['locations/2', 'accounts/42'],
      ['locations/3', 'accounts/7'],
    ])
    const url = new URL(h.gmbFetch.mock.calls[2][0])
    expect(url.pathname).toBe('/v1/accounts/42/locations')
    expect(url.searchParams.get('pageToken')).toBe('p2')
    expect(url.searchParams.get('readMask')).toContain('metadata')
  })
})

describe('getListingPhoto', () => {
  test('demande une vignette plutôt que la photo en taille d\'origine', async () => {
    h.gmbFetch.mockResolvedValueOnce(json({ mediaItems: [{ mediaFormat: 'PHOTO', googleUrl: 'https://lh3.googleusercontent.com/p/abc=s0' }] }))
    expect(await getListingPhoto('locations/1', 'accounts/7')).toBe('https://lh3.googleusercontent.com/p/abc=s400')
  })

  test('préfère la couverture, sinon la première photo', async () => {
    const photo = (googleUrl: string, category: string) => ({ mediaFormat: 'PHOTO', googleUrl, locationAssociation: { category } })
    h.gmbFetch.mockResolvedValueOnce(json({ mediaItems: [photo('a', 'ADDITIONAL'), photo('b', 'COVER')] }))
    expect(await getListingPhoto('locations/1', 'accounts/7')).toBe('b')
    h.gmbFetch.mockResolvedValueOnce(json({ mediaItems: [{ mediaFormat: 'VIDEO', googleUrl: 'v' }, photo('a', 'ADDITIONAL')] }))
    expect(await getListingPhoto('locations/1', 'accounts/7')).toBe('a')
    h.gmbFetch.mockResolvedValueOnce(json({}))
    expect(await getListingPhoto('locations/1', 'accounts/7')).toBeUndefined()
  })
})
