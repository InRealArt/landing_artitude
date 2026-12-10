import { beforeEach, describe, expect, test, vi } from 'vitest'
import fr from '@/dictionaries/fr.json'
import en from '@/dictionaries/en.json'

const h = vi.hoisted(() => ({ findMany: vi.fn(), google: vi.fn() }))
vi.mock('@/lib/gmb/map-cache', () => ({ getGoogleMapListings: h.google }))
vi.mock('@/lib/prisma', () => ({ prisma: { artitudeRegistration: { findMany: h.findMany } } }))
vi.mock('@/lib/dictionaries', () => ({
  hasLocale: (l: string) => l === 'fr' || l === 'en',
  getDictionary: async (l: string) => (l === 'en' ? en : fr),
}))
vi.mock('@/lib/gmb-client', () => ({ getAccessToken: vi.fn(() => { throw new Error('google must not be called') }) }))

import { GET } from '@/app/api/gmb/locations/route'

const reg = (n: number, over: Record<string, any> = {}) => ({
  publicId: 'p' + n,
  businessName: 'Atelier ' + n,
  addressLine: '1 rue A',
  postalCode: '75001',
  locality: 'Paris',
  latitude: '48.856600',
  longitude: '2.352200',
  discipline: 'peinture',
  businessDescription: 'desc',
  websiteUri: 'https://x.fr',
  photoUrls: { cover: 'https://img/cover' + n + '.jpg', exterior: [] },
  ...over,
})

const call = async (url = 'http://localhost/api/gmb/locations?locale=fr') => {
  const res = await GET({ nextUrl: new URL(url) } as any)
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.google.mockResolvedValue([])
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('no network') }))
})

describe('cache', () => {
  const CC = 'public, s-maxage=300, stale-while-revalidate=3600'
  test('réponse nominale: Cache-Control public', async () => {
    h.findMany.mockResolvedValue([reg(1)])
    const res = await GET({ nextUrl: new URL('http://localhost/api/gmb/locations?locale=fr') } as any)
    expect(res.headers.get('Cache-Control')).toBe(CC)
  })
  test('repli après erreur base: Cache-Control public aussi', async () => {
    h.findMany.mockRejectedValue(new Error('db'))
    const res = await GET({ nextUrl: new URL('http://localhost/api/gmb/locations?locale=fr') } as any)
    expect((await res.json()).source).toBe('fallback')
    expect(res.headers.get('Cache-Control')).toBe(CC)
  })
})

describe('carte', () => {
  test('carte: 6 ateliers de démonstration, puis les fiches VERIFIED avec coordonnées', async () => {
    h.findMany.mockResolvedValue([reg(1)])
    const { status, body } = await call()
    expect(status).toBe(200)
    expect(body.source).toBe('mixed')
    expect(body.locations).toHaveLength(7)
    expect(body.locations[0].id).toBe('florence-autelin')
    const l = body.locations[6]
    expect(l).toMatchObject({
      id: 'reg-p1', title: 'Atelier 1', city: 'Paris', lat: 48.8566, lng: 2.3522,
      category: 'Peinture / Dessin', imageUrl: 'https://img/cover1.jpg',
    })
    expect(h.findMany.mock.calls[0][0].where).toMatchObject({ status: 'VERIFIED', latitude: { not: null }, longitude: { not: null } })
  })

  test('carte: fiche sans coordonnées absente', async () => {
    h.findMany.mockResolvedValue([reg(1, { latitude: null })])
    const { body } = await call()
    expect(body.locations).toHaveLength(6)
    expect(body.source).toBe('fallback')
  })

  test('carte: aucune donnée personnelle ni identifiant exposé', async () => {
    h.findMany.mockResolvedValue([reg(1, { contactEmail: 'a@b.fr', phone: '+33100', gmbLocationName: 'locations/1' })])
    const { body } = await call()
    const s = JSON.stringify(body.locations[6])
    expect(s).not.toMatch(/a@b\.fr|\+33100|locations\/1/)
  })

  test('carte: panne de base → démonstration, statut 200', async () => {
    h.findMany.mockRejectedValue(new Error('db down'))
    const { status, body } = await call()
    expect(status).toBe(200)
    expect(body.source).toBe('fallback')
    expect(body.locations).toHaveLength(6)
  })

  test('carte: plus de 3 fiches vérifiées toutes renvoyées', async () => {
    h.findMany.mockResolvedValue([1, 2, 3, 4, 5].map((n) => reg(n)))
    const { body } = await call()
    expect(body.locations).toHaveLength(11)
  })

  const google = (n: number, title: string) => ({
    locationName: 'locations/' + n,
    location: { id: 'gmb-' + n, title, address: 'a', city: 'c', lat: 1, lng: 2 },
  })

  test('carte: fiches Google ajoutées, sans doublon avec la démonstration ni les inscriptions', async () => {
    h.findMany.mockResolvedValue([reg(1, { gmbLocationName: 'locations/7' })])
    h.google.mockResolvedValue([
      google(5, 'Catherine Sénéchal - artiste Inrealart'),
      google(6, 'Nelson Maz - artiste InRealArt'),
      google(7, 'Autre nom chez Google'),
      google(8, 'Atelier 1'),
      google(9, 'Maz Nelson'),
    ])
    const { body } = await call()
    expect(body.locations.slice(6).map((l: { id: string }) => l.id)).toEqual(['reg-p1', 'gmb-6'])
    expect(body.source).toBe('mixed')
  })

  test('carte: lien Google Maps repris pour la démonstration, les inscriptions et les fiches Google', async () => {
    h.findMany.mockResolvedValue([
      reg(1, { gmbLocationName: 'locations/7', artitudeArtist: { googleBusinessProfileUrl: 'https://maps/reg1' } }),
      reg(2, { gmbLocationName: 'locations/9' }),
    ])
    const withUrl = (n: number, title: string) => ({ ...google(n, title), location: { ...google(n, title).location, mapsUrl: 'https://maps/' + n } })
    h.google.mockResolvedValue([withUrl(5, 'Catherine Sénéchal - artiste Inrealart'), withUrl(6, 'Nelson Maz'), withUrl(9, 'Autre nom')])
    const { body } = await call()
    const urls = Object.fromEntries(body.locations.map((l: { id: string; mapsUrl?: string }) => [l.id, l.mapsUrl]))
    expect(urls).toMatchObject({ 'catherine-senechal': 'https://maps/5', 'reg-p1': 'https://maps/reg1', 'reg-p2': 'https://maps/9', 'gmb-6': 'https://maps/6' })
  })

  test.each(['fr', 'en'])('carte %s: aucun doublon avec les ateliers fixes, tous ont un nom', async (locale) => {
    h.findMany.mockResolvedValue([])
    h.google.mockResolvedValue(
      ['Florence Autelin', 'Catherine Sénéchal', 'Sandrine Hirson', 'François Poulat', 'Franck Alagna', 'Eaudalix'].map((n, i) => google(i, n + ' - artiste Inrealart')),
    )
    const { body } = await call('http://localhost/api/gmb/locations?locale=' + locale)
    expect(body.locations).toHaveLength(6)
    for (const l of body.locations) expect(l.title).not.toBe(l.id)
  })

  test('carte: Google en panne → démonstration et inscriptions', async () => {
    h.findMany.mockResolvedValue([reg(1)])
    h.google.mockRejectedValue(new Error('google down'))
    const { status, body } = await call()
    expect(status).toBe(200)
    expect(body.locations).toHaveLength(7)
  })

  test('carte: base en panne → les fiches Google ne sont pas ajoutées', async () => {
    h.findMany.mockRejectedValue(new Error('db down'))
    h.google.mockResolvedValue([google(6, 'Nelson Maz')])
    const { body } = await call()
    expect(body.locations).toHaveLength(6)
  })
})
