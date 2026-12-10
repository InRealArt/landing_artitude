import { beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({ gmbFetch: vi.fn() }))
vi.mock('@/lib/gmb-client', () => ({ gmbFetch: h.gmbFetch, getAccessToken: vi.fn(async () => 't') }))

import { getListingPhoto, listAccountListings } from '@/lib/gmb/api'

const json = (body: unknown) => new Response(JSON.stringify(body))

beforeEach(() => {
  h.gmbFetch.mockReset()
  vi.stubEnv('GOOGLE_GMB_ACCOUNT_ID', '42')
})

describe('listAccountListings', () => {
  test('suit la pagination', async () => {
    h.gmbFetch.mockResolvedValueOnce(json({ locations: [{ name: 'locations/1' }], nextPageToken: 'p2' }))
    h.gmbFetch.mockResolvedValueOnce(json({ locations: [{ name: 'locations/2' }] }))
    expect((await listAccountListings()).map((l) => l.name)).toEqual(['locations/1', 'locations/2'])
    const url = new URL(h.gmbFetch.mock.calls[1][0])
    expect(url.pathname).toBe('/v1/accounts/42/locations')
    expect(url.searchParams.get('pageToken')).toBe('p2')
    expect(url.searchParams.get('readMask')).toContain('metadata')
  })
})

describe('getListingPhoto', () => {
  test('préfère la couverture, sinon la première photo', async () => {
    const photo = (googleUrl: string, category: string) => ({ mediaFormat: 'PHOTO', googleUrl, locationAssociation: { category } })
    h.gmbFetch.mockResolvedValueOnce(json({ mediaItems: [photo('a', 'ADDITIONAL'), photo('b', 'COVER')] }))
    expect(await getListingPhoto('locations/1')).toBe('b')
    h.gmbFetch.mockResolvedValueOnce(json({ mediaItems: [{ mediaFormat: 'VIDEO', googleUrl: 'v' }, photo('a', 'ADDITIONAL')] }))
    expect(await getListingPhoto('locations/1')).toBe('a')
    h.gmbFetch.mockResolvedValueOnce(json({}))
    expect(await getListingPhoto('locations/1')).toBeUndefined()
  })
})
