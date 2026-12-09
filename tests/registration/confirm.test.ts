import { beforeEach, describe, expect, test, vi } from 'vitest'

const { rows, artists, artitudeArtists, images, prismaMock, alertTeam, sendPendingReviewEmail, addContactToBrevo, provisionRegistration, afterMock } = vi.hoisted(() => {
  const rows: Array<Record<string, any>> = []
  const artists: Array<Record<string, any>> = []
  const artitudeArtists: Array<Record<string, any>> = []
  const images: Array<Record<string, any>> = []
  const prismaMock = {
    artitudeRegistration: {
      findUnique: vi.fn(async ({ where }: any) =>
        rows.find((r) => (where.id !== undefined ? r.id === where.id : r.confirmationTokenHash === where.confirmationTokenHash)) ?? null),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const matched = rows.filter((r) => r.id === where.id && (!where.status || r.status === where.status))
        matched.forEach((r) => Object.assign(r, data))
        return { count: matched.length }
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = rows.find((r) => r.id === where.id)!
        Object.assign(row, data)
        return row
      }),
    },
    artist: {
      findFirst: vi.fn(async ({ where }: any) =>
        artists.find((a) => a.name.toLowerCase() === where.name.equals.toLowerCase() && a.surname.toLowerCase() === where.surname.equals.toLowerCase()) ?? null),
      create: vi.fn(async ({ data }: any) => {
        const a = { id: artists.length + 100, ...data }
        artists.push(a)
        return a
      }),
    },
    $transaction: vi.fn(async (fn: any) => {
      const all = [rows, artists, artitudeArtists, images]
      const snap = all.map((a) => a.map((x) => ({ o: x, c: { ...x } })))
      try {
        return await fn(prismaMock)
      } catch (e) {
        all.forEach((a, i) => { a.length = 0; snap[i].forEach(({ o, c }) => { Object.assign(o, c); a.push(o) }) })
        throw e
      }
    }),
    country: { findUnique: vi.fn(async ({ where }: any) => (where.code === 'FR' ? { code: 'FR' } : null)) },
    artitudeArtist: {
      findUnique: vi.fn(async ({ where }: any) => artitudeArtists.find((a) => a.artistId === where.artistId) ?? null),
      create: vi.fn(async ({ data }: any) => {
        const a = { id: artitudeArtists.length + 200, ...data }
        artitudeArtists.push(a)
        return a
      }),
    },
    artitudeArtistImages: {
      findUnique: vi.fn(async ({ where }: any) => images.find((i) => i.artitudeArtistId === where.artitudeArtistId) ?? null),
      create: vi.fn(async ({ data }: any) => {
        images.push(data)
        return data
      }),
    },
  }
  return {
    rows, artists, artitudeArtists, images, prismaMock,
    alertTeam: vi.fn(async (..._a: unknown[]) => {}),
    sendPendingReviewEmail: vi.fn(async (..._a: unknown[]) => {}),
    addContactToBrevo: vi.fn(async (..._a: unknown[]) => {}),
    provisionRegistration: vi.fn(async (_id: string) => {}),
    afterMock: vi.fn((cb: () => unknown) => { void cb() }),
  }
})
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/registration/notify', () => ({ alertTeam, sendPendingReviewEmail }))
vi.mock('@/lib/brevo', () => ({ addContactToBrevo }))
vi.mock('@/lib/registration/provision', () => ({ provisionRegistration }))
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: afterMock }))

import { hashToken } from '@/lib/registration/tokens'
import { confirmRegistration, createArtistRecords } from '@/lib/registration/confirm'
import { POST } from '@/app/api/artitude/confirm/route'

const TOKEN = 'tok-123'
function reg(over: Record<string, any> = {}) {
  const row: Record<string, any> = {
    id: 1, publicId: 'pub-1', status: 'PENDING_CONFIRMATION', firstName: 'Ada', lastName: 'Lovelace',
    contactEmail: 'ada@example.com', language: 'fr', businessName: 'Atelier Ada', businessDescription: 'Peinture',
    addressLine: '1 rue X', postalCode: '75001', locality: 'Paris', regionCode: 'FR', phone: '+33100000000',
    websiteUri: 'https://ada.test', hours: [{ day: 'MONDAY', open: true, openTime: '09:00', closeTime: '18:00' }],
    latitude: 48.85, longitude: 2.35, publicAccess: 'HOURS',
    photoUrls: { cover: 'c.jpg', exterior: ['e1.jpg'], interior: ['i1.jpg', 'i2.jpg'], owner: 'o.jpg', artworks: ['a1.jpg'] },
    artistImageUrl: 'artist.webp', newsletterConsentAt: null, artitudeArtistId: null,
    confirmationTokenHash: hashToken(TOKEN), confirmationExpiresAt: new Date(Date.now() + 86_400_000), confirmedAt: null,
    ...over,
  }
  rows.push(row)
  return row
}

beforeEach(() => {
  rows.length = 0; artists.length = 0; artitudeArtists.length = 0; images.length = 0
  vi.clearAllMocks()
  vi.unstubAllEnvs()
})

describe('confirmRegistration', () => {
  test('jeton valide: CONFIRMED, confirmedAt, Artist et ArtitudeArtist créés', async () => {
    const r = reg()
    const res = await confirmRegistration(TOKEN)
    expect(res).toEqual({ outcome: 'CONFIRMED', publicId: 'pub-1' })
    expect(r.status).toBe('CONFIRMED')
    expect(r.confirmedAt).toBeInstanceOf(Date)
    expect(r.confirmationExpiresAt).toBeNull()
    expect(artists).toHaveLength(1)
    expect(artists[0]).toMatchObject({ name: 'Ada', surname: 'Lovelace', imageUrl: 'artist.webp', countryCode: 'FR' })
    expect(artitudeArtists).toHaveLength(1)
    expect(r.artitudeArtistId).toBe(artitudeArtists[0].id)
  })

  test('jeton expiré: EXPIRED, aucune écriture', async () => {
    reg({ confirmationExpiresAt: new Date(Date.now() - 1000) })
    expect(await confirmRegistration(TOKEN)).toEqual({ outcome: 'EXPIRED' })
    expect(prismaMock.artitudeRegistration.updateMany).not.toHaveBeenCalled()
    expect(artists).toHaveLength(0)
  })

  test('jeton inconnu: INVALID', async () => {
    reg()
    expect(await confirmRegistration('nope')).toEqual({ outcome: 'INVALID' })
  })

  test('second clic: ALREADY_DONE, pas de second Artist', async () => {
    reg()
    await confirmRegistration(TOKEN)
    expect(await confirmRegistration(TOKEN)).toEqual({ outcome: 'ALREADY_DONE' })
    expect(artists).toHaveLength(1)
    expect(artitudeArtists).toHaveLength(1)
  })

  test('publicAccess NO: records créés, NEEDS_REVIEW, alerte CLOSED_TO_PUBLIC', async () => {
    const r = reg({ publicAccess: 'NO' })
    expect(await confirmRegistration(TOKEN)).toEqual({ outcome: 'NEEDS_REVIEW' })
    expect(r.status).toBe('NEEDS_REVIEW')
    expect(artists).toHaveLength(1)
    expect(artitudeArtists).toHaveLength(1)
    expect(alertTeam).toHaveBeenCalledWith('CLOSED_TO_PUBLIC', expect.anything(), undefined)
  })

  test('publicAccess APPOINTMENT: CONFIRMED', async () => {
    reg({ publicAccess: 'APPOINTMENT' })
    expect((await confirmRegistration(TOKEN)).outcome).toBe('CONFIRMED')
  })

  test('ArtitudeArtist créé avec googleBusinessProfileUrl vide et horaires', async () => {
    const r = reg()
    await confirmRegistration(TOKEN)
    expect(artitudeArtists[0]).toMatchObject({ googleBusinessProfileUrl: '', addressLine1: '1 rue X', city: 'Paris', openingHours: r.hours, countryCode: 'FR' })
  })

  test('même nom qu\'un Artist: NEEDS_REVIEW, alerte NAME_MATCH, ni rattachement ni création', async () => {
    artists.push({ id: 1, name: 'ADA', surname: 'lovelace' })
    const r = reg()
    expect(await confirmRegistration(TOKEN)).toEqual({ outcome: 'NEEDS_REVIEW' })
    expect(r.status).toBe('NEEDS_REVIEW')
    expect(r.reviewReason).toBe('NAME_MATCH')
    expect(alertTeam).toHaveBeenCalledWith('NAME_MATCH', expect.anything(), expect.any(String))
    expect(artists).toHaveLength(1)
    expect(artitudeArtists).toHaveLength(0)
    expect(r.artitudeArtistId).toBeNull()
  })

  test('newsletter cochée: contact Brevo ajouté après le clic', async () => {
    reg({ newsletterConsentAt: new Date() })
    await confirmRegistration(TOKEN)
    expect(addContactToBrevo).toHaveBeenCalledWith('ada@example.com', 'fr', expect.any(String))
  })

  test('newsletter non cochée: Brevo non appelé', async () => {
    reg()
    await confirmRegistration(TOKEN)
    expect(addContactToBrevo).not.toHaveBeenCalled()
  })

  test('panne Brevo: la confirmation réussit quand même', async () => {
    reg({ newsletterConsentAt: new Date() })
    addContactToBrevo.mockRejectedValueOnce(new Error('boom ada@example.com'))
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await confirmRegistration(TOKEN)).outcome).toBe('CONFIRMED')
    expect(JSON.stringify(err.mock.calls)).not.toContain('ada@example.com')
    err.mockRestore()
  })

  test('panne d\'alerte: NEEDS_REVIEW réussit quand même', async () => {
    reg({ publicAccess: 'NO' })
    alertTeam.mockRejectedValueOnce(new Error('x'))
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await confirmRegistration(TOKEN)).outcome).toBe('NEEDS_REVIEW')
    err.mockRestore()
  })

  test('ArtitudeArtistImages rempli depuis photoUrls', async () => {
    reg()
    await confirmRegistration(TOKEN)
    expect(images[0]).toMatchObject({
      coverImage: 'c.jpg', exteriorImages: ['e1.jpg'], interiorImages: ['i1.jpg', 'i2.jpg'],
      artistImages: ['o.jpg'], otherImages: ['a1.jpg'],
    })
  })

  test('échec de création: statut remis en attente pour réessayer', async () => {
    const r = reg()
    prismaMock.artist.create.mockRejectedValueOnce(new Error('db'))
    await expect(confirmRegistration(TOKEN)).rejects.toThrow()
    expect(r.status).toBe('PENDING_CONFIRMATION')
  })
})

describe('createArtistRecords', () => {
  test('idempotent', async () => {
    reg()
    await createArtistRecords(1)
    await createArtistRecords(1)
    expect(artists).toHaveLength(1)
    expect(artitudeArtists).toHaveLength(1)
    expect(images).toHaveLength(1)
  })

  test('homonyme sans option: ni rattachement ni création, erreur claire', async () => {
    artists.push({ id: 1, name: 'Ada', surname: 'Lovelace' })
    reg()
    await expect(createArtistRecords(1)).rejects.toThrow(/same name/)
    expect(artists).toHaveLength(1)
    expect(artitudeArtists).toHaveLength(0)
  })

  test('échec sur artitudeArtist.create: rien ne reste, le nouvel essai réussit sans NAME_MATCH', async () => {
    const r = reg()
    prismaMock.artitudeArtist.create.mockRejectedValueOnce(new Error('db'))
    await expect(confirmRegistration(TOKEN)).rejects.toThrow()
    expect(artists).toHaveLength(0)
    expect(artitudeArtists).toHaveLength(0)
    expect(r.status).toBe('PENDING_CONFIRMATION')
    expect((await confirmRegistration(TOKEN)).outcome).toBe('CONFIRMED')
    expect(artists).toHaveLength(1)
    expect(artitudeArtists).toHaveLength(1)
    expect(images).toHaveLength(1)
  })

  test('échec sur la création des images: rien ne reste, le nouvel essai réussit sans NAME_MATCH', async () => {
    const r = reg()
    prismaMock.artitudeArtistImages.create.mockRejectedValueOnce(new Error('db'))
    await expect(confirmRegistration(TOKEN)).rejects.toThrow()
    expect(artists).toHaveLength(0)
    expect(artitudeArtists).toHaveLength(0)
    expect(images).toHaveLength(0)
    expect((await confirmRegistration(TOKEN)).outcome).toBe('CONFIRMED')
    expect(r.reviewReason ?? null).toBeNull()
    expect(images).toHaveLength(1)
  })

  test('ArtitudeArtist existant sans images: les images sont créées', async () => {
    reg()
    artitudeArtists.push({ id: 500, artistId: 7 })
    await createArtistRecords(1, { linkArtistId: 7 })
    expect(artitudeArtists).toHaveLength(1)
    expect(images[0].artitudeArtistId).toBe(500)
  })

  test('linkArtistId rattache un Artist existant sans en créer', async () => {
    const r = reg()
    await createArtistRecords(1, { linkArtistId: 7 })
    expect(artists).toHaveLength(0)
    expect(artitudeArtists[0].artistId).toBe(7)
    expect(r.artitudeArtistId).toBe(artitudeArtists[0].id)
  })

  test('linkArtistId: refusé si l\'ArtitudeArtist a déjà une URL Google', async () => {
    const r = reg()
    artitudeArtists.push({ id: 500, artistId: 7, googleBusinessProfileUrl: 'https://maps.google.com/?cid=9' })
    await expect(createArtistRecords(1, { linkArtistId: 7 })).rejects.toThrow(/already has a Google Business Profile/)
    expect(r.artitudeArtistId ?? null).toBeNull()
    expect(artitudeArtists[0].googleBusinessProfileUrl).toBe('https://maps.google.com/?cid=9')
  })

  test('linkArtistId: ArtitudeArtist existant à URL vide accepté', async () => {
    reg()
    artitudeArtists.push({ id: 500, artistId: 7, googleBusinessProfileUrl: '' })
    await createArtistRecords(1, { linkArtistId: 7 })
    expect(artitudeArtists).toHaveLength(1)
  })

  test('forceNewArtist crée un Artist malgré un nom identique', async () => {
    artists.push({ id: 1, name: 'Ada', surname: 'Lovelace' })
    reg()
    await createArtistRecords(1, { forceNewArtist: true })
    expect(artists).toHaveLength(2)
  })
})

describe('POST /api/artitude/confirm', () => {
  test('maxDuration de 300 s pour la chaîne after()', async () => {
    const route = await import('@/app/api/artitude/confirm/route')
    expect(route.maxDuration).toBe(300)
  })

  const call = (body: unknown) => POST(new Request('http://x/api/artitude/confirm', { method: 'POST', body: JSON.stringify(body) }) as any)

  test('flag désactivé: 404', async () => {
    vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'false')
    expect((await call({ token: TOKEN })).status).toBe(404)
  })

  test('CONFIRMED: provisionnement lancé après la réponse, sans identifiant dans la réponse', async () => {
    vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'true')
    reg()
    const res = await call({ token: TOKEN })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ outcome: 'CONFIRMED' })
    expect(afterMock).toHaveBeenCalledTimes(1)
    expect(provisionRegistration).toHaveBeenCalledWith('pub-1')
  })

  test('NEEDS_REVIEW: pas de provisionnement', async () => {
    vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'true')
    reg({ publicAccess: 'NO' })
    expect(await (await call({ token: TOKEN })).json()).toEqual({ outcome: 'NEEDS_REVIEW' })
    expect(provisionRegistration).not.toHaveBeenCalled()
  })

  test('corps invalide: 400', async () => {
    vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'true')
    expect((await call({ token: 5 })).status).toBe(400)
  })
})

describe('page', () => {
  test('GET de la page ne change rien', async () => {
    vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'true')
    vi.resetModules()
    vi.doMock('@/lib/dictionaries', () => ({ hasLocale: () => true, getDictionary: async () => ({ registration: { confirm: {} } }) }))
    vi.doMock('@/components/layout/Header', () => ({ default: () => null }))
    vi.doMock('@/components/layout/Footer', () => ({ default: () => null }))
    vi.doMock('@/components/registration/ConfirmRegistration', () => ({ default: () => null }))
    vi.doMock('next/navigation', () => ({ redirect: vi.fn(), notFound: vi.fn() }))
    const page = (await import('@/app/[lang]/inscription/confirmer/page')).default
    reg()
    await page({ params: Promise.resolve({ lang: 'fr' }), searchParams: Promise.resolve({ token: TOKEN }) })
    expect(prismaMock.artitudeRegistration.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.artitudeRegistration.findUnique).not.toHaveBeenCalled()
    expect(addContactToBrevo).not.toHaveBeenCalled()
    expect(rows[0].status).toBe('PENDING_CONFIRMATION')
  })
})
