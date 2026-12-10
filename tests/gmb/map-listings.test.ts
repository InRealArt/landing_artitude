import { describe, expect, test, vi } from 'vitest'
import { buildMapListings, nameKey, type AccountListing } from '@/lib/gmb/map-listings'

const listing = (id: string, over: Partial<AccountListing> = {}): AccountListing => ({
  name: 'locations/' + id,
  title: 'Anna Normand - artiste InRealArt',
  storefrontAddress: { addressLines: ['3 rue des Arts'], postalCode: '33000', locality: 'Bordeaux', regionCode: 'FR' },
  latlng: { latitude: 44.8, longitude: -0.5 },
  metadata: { hasVoiceOfMerchant: true },
  openInfo: { status: 'OPEN' },
  categories: { primaryCategory: { displayName: "Atelier d'artiste" } },
  ...over,
})
const deps = () => ({
  geocode: vi.fn(async () => ({ lat: 1, lng: 2 })),
  photo: vi.fn(async () => 'https://lh3/photo' as string | undefined),
  pause: vi.fn(async () => {}),
})

describe('nameKey', () => {
  test('ignore accents, ordre des mots, « atelier » et la mention InRealArt', () => {
    expect(nameKey('Catherine Sénéchal - artiste Inrealart')).toBe(nameKey('Atelier Catherine Sénéchal'))
    expect(nameKey('Lepage Gil - artiste InRealArt')).toBe(nameKey('Gil Lepage'))
  })
})

describe('buildMapListings', () => {
  test('fiche vérifiée avec adresse : affichée avec ses coordonnées et sa photo', async () => {
    const d = deps()
    const { shown } = await buildMapListings([listing('1')], [], d)
    expect(shown).toEqual([
      {
        locationName: 'locations/1',
        location: {
          id: 'gmb-1', title: 'Anna Normand - artiste InRealArt', address: '3 rue des Arts, 33000 Bordeaux', city: 'Bordeaux',
          lat: 44.8, lng: -0.5, category: "Atelier d'artiste", imageUrl: 'https://lh3/photo',
          websiteUri: undefined, description: undefined,
        },
      },
    ])
    expect(d.geocode).not.toHaveBeenCalled()
  })

  test.each([
    ['non vérifiée', { metadata: {} }],
    ['adresse masquée', { storefrontAddress: undefined }],
    ['se déplace chez le client', { serviceArea: { businessType: 'CUSTOMER_LOCATION_ONLY' } }],
    ['fermée', { openInfo: { status: 'CLOSED_PERMANENTLY' } }],
    ['fiche de test', { title: 'Atelier Test Artitude' }],
  ] as [string, Partial<AccountListing>][])('écartée : %s', async (reason, over) => {
    const d = deps()
    const { shown, skipped } = await buildMapListings([listing('1', over)], [], d)
    expect(shown).toEqual([])
    expect(skipped).toEqual([{ locationName: 'locations/1', title: over.title ?? 'Anna Normand - artiste InRealArt', reason }])
    expect(d.photo).not.toHaveBeenCalled()
  })

  test('la photo est lue dans le compte qui possède la fiche', async () => {
    const d = deps()
    await buildMapListings([listing('1', { account: 'accounts/7' })], [], d)
    expect(d.photo).toHaveBeenCalledWith('locations/1', 'accounts/7')
  })

  test('exclusion par identifiant ou par nom', async () => {
    for (const excluded of ['locations/1', 'Anna Normand']) {
      const { shown, skipped } = await buildMapListings([listing('1')], [excluded], deps())
      expect(shown).toEqual([])
      expect(skipped[0].reason).toBe('exclue')
    }
  })

  test('sans coordonnées Google : géocode, une requête à la fois avec une pause entre deux', async () => {
    const d = deps()
    const { shown } = await buildMapListings([listing('1', { latlng: undefined }), listing('2', { latlng: undefined })], [], d)
    expect(shown.map((s) => [s.location.lat, s.location.lng])).toEqual([[1, 2], [1, 2]])
    expect(d.geocode).toHaveBeenCalledWith('3 rue des Arts', '33000', 'Bordeaux', 'FR')
    expect(d.pause).toHaveBeenCalledTimes(1)
  })

  test('géocodage sans résultat : écartée ; photo en échec : affichée sans photo', async () => {
    const d = deps()
    d.geocode.mockResolvedValue(null as never)
    expect((await buildMapListings([listing('1', { latlng: undefined })], [], d)).skipped[0].reason).toBe('adresse introuvable')
    d.photo.mockRejectedValue(new Error('media'))
    expect((await buildMapListings([listing('1')], [], d)).shown[0].location.imageUrl).toBeUndefined()
  })
})
