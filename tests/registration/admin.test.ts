import { beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => {
  class HomonymArtistError extends Error {}
  class ArtistAlreadyListedError extends Error {}
  const rows: Array<Record<string, any>> = []
  const artists: Array<Record<string, any>> = []
  const match = (r: any, where: any = {}) => Object.entries(where).every(([k, v]) => r[k] === v)
  const reg = {
    findUnique: vi.fn(async ({ where }: any) => rows.find((r) => match(r, where)) ?? null),
    findMany: vi.fn(async () => rows),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const m = rows.filter((r) => match(r, where))
      m.forEach((r) => Object.assign(r, data))
      return { count: m.length }
    }),
  }
  const artist = {
    update: vi.fn(async ({ where, data }: any) => {
      const a = artists.find((x) => x.id === where.id)!
      Object.assign(a, data)
      return a
    }),
  }
  const prismaMock: any = { artitudeRegistration: reg, artitudeArtist: artist }
  prismaMock.$transaction = vi.fn(async (fn: any) => fn(prismaMock))
  return { rows, artists, prismaMock, HomonymArtistError, ArtistAlreadyListedError, createArtistRecords: vi.fn(), provisionRegistration: vi.fn() }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.prismaMock }))
vi.mock('@/lib/registration/confirm', () => ({
  createArtistRecords: h.createArtistRecords,
  HomonymArtistError: h.HomonymArtistError,
  ArtistAlreadyListedError: h.ArtistAlreadyListedError,
}))
vi.mock('@/lib/registration/provision', () => ({ provisionRegistration: h.provisionRegistration }))

import { closeAsRejected, closeAsVerified, retryRegistration } from '@/lib/registration/admin'

function seed(over: Record<string, any> = {}) {
  const r = {
    id: 1, publicId: 'pub-1', status: 'NEEDS_REVIEW', reviewReason: 'GOOGLE_DUPLICATE', artitudeArtistId: 10,
    gmbAttemptCount: 5, gmbLastError: 'boom', gmbNextAttemptAt: new Date(), gmbLockedUntil: new Date(),
    skipDuplicateCheck: false, ...over,
  }
  h.rows.push(r)
  return r
}

beforeEach(() => {
  h.rows.length = 0
  h.artists.length = 0
  h.artists.push({ id: 10, googleBusinessProfileUrl: '' })
  vi.clearAllMocks()
  h.createArtistRecords.mockResolvedValue(undefined)
  h.provisionRegistration.mockResolvedValue(undefined)
})

describe('retryRegistration', () => {
  test('retry: CONFIRMED, compteur à zéro, puis provision', async () => {
    const r = seed()
    await retryRegistration('pub-1')
    expect(r.status).toBe('CONFIRMED')
    expect(r.gmbAttemptCount).toBe(0)
    expect(r.gmbLastError).toBeNull()
    expect(r.gmbNextAttemptAt).toBeNull()
    expect(r.gmbLockedUntil).toBeNull()
    expect(h.provisionRegistration).toHaveBeenCalledWith('pub-1')
    expect(h.createArtistRecords).not.toHaveBeenCalled()
  })

  test('retry sur VERIFIED: refusé', async () => {
    const r = seed({ status: 'VERIFIED' })
    await expect(retryRegistration('pub-1')).rejects.toThrow()
    expect(r.status).toBe('VERIFIED')
    expect(h.provisionRegistration).not.toHaveBeenCalled()
  })

  test('retry: inscription introuvable refusée', async () => {
    await expect(retryRegistration('nope')).rejects.toThrow()
  })

  test('retry avec --skip-duplicate-check: le contrôle est désactivé', async () => {
    const r = seed()
    await retryRegistration('pub-1', { skipDuplicateCheck: true })
    expect(r.skipDuplicateCheck).toBe(true)
  })

  test('retry avec --link-artist: relie cet Artist', async () => {
    seed({ artitudeArtistId: null, reviewReason: 'NAME_MATCH' })
    await retryRegistration('pub-1', { linkArtistId: 42 })
    expect(h.createArtistRecords).toHaveBeenCalledWith(1, { linkArtistId: 42, forceNewArtist: undefined })
    expect(h.provisionRegistration).toHaveBeenCalled()
  })

  test('retry avec --new-artist: crée un nouvel Artist', async () => {
    seed({ artitudeArtistId: null })
    await retryRegistration('pub-1', { forceNewArtist: true })
    expect(h.createArtistRecords).toHaveBeenCalledWith(1, { linkArtistId: undefined, forceNewArtist: true })
  })

  test("retry d'un homonyme sans --link-artist ni --new-artist: refusé", async () => {
    const r = seed({ artitudeArtistId: null })
    h.createArtistRecords.mockRejectedValue(new h.HomonymArtistError())
    await expect(retryRegistration('pub-1')).rejects.toThrow(/--link-artist/)
    expect(r.status).toBe('NEEDS_REVIEW')
    expect(h.provisionRegistration).not.toHaveBeenCalled()
  })

  test('retry: --link-artist vers un Artist déjà listé chez Google: refusé, conseille close-verified ou reject', async () => {
    const r = seed({ artitudeArtistId: null })
    h.createArtistRecords.mockRejectedValue(new h.ArtistAlreadyListedError())
    await expect(retryRegistration('pub-1', { linkArtistId: 42 })).rejects.toThrow(/close-verified/)
    expect(r.status).toBe('NEEDS_REVIEW')
    expect(h.provisionRegistration).not.toHaveBeenCalled()
  })

  test('retry: option de rattachement alors que artitudeArtistId existe: erreur claire', async () => {
    const r = seed()
    await expect(retryRegistration('pub-1', { linkArtistId: 42 })).rejects.toThrow(/already has an ArtitudeArtist/)
    await expect(retryRegistration('pub-1', { forceNewArtist: true })).rejects.toThrow(/already has an ArtitudeArtist/)
    expect(r.status).toBe('NEEDS_REVIEW')
    expect(h.provisionRegistration).not.toHaveBeenCalled()
  })

  test('retry: remet verificationExpiresAt à zéro', async () => {
    const r: Record<string, any> = seed({ verificationExpiresAt: new Date() })
    await retryRegistration('pub-1')
    expect(r.verificationExpiresAt).toBeNull()
  })

  test('retry: les deux options à la fois sont refusées', async () => {
    seed({ artitudeArtistId: null })
    await expect(retryRegistration('pub-1', { linkArtistId: 1, forceNewArtist: true })).rejects.toThrow()
  })
})

describe('closeAsRejected', () => {
  test('reject: REJECTED, Artist et ArtitudeArtist conservés', async () => {
    const r = seed()
    await closeAsRejected('pub-1', 'doublon')
    expect(r.status).toBe('REJECTED')
    expect(r.artitudeArtistId).toBe(10)
    expect(h.artists).toHaveLength(1)
  })

  test('reject: refusé hors NEEDS_REVIEW', async () => {
    seed({ status: 'VERIFIED' })
    await expect(closeAsRejected('pub-1', 'x')).rejects.toThrow()
  })
})

describe('closeAsVerified', () => {
  test('close-verified: VERIFIED et URL dans ArtitudeArtist', async () => {
    const r = seed()
    await closeAsVerified('pub-1', 'https://maps.google.com/?cid=1')
    expect(r.status).toBe('VERIFIED')
    expect(h.artists[0].googleBusinessProfileUrl).toBe('https://maps.google.com/?cid=1')
  })

  test('close-verified: URL non https refusée', async () => {
    const r = seed()
    await expect(closeAsVerified('pub-1', 'http://maps.google.com/x')).rejects.toThrow()
    await expect(closeAsVerified('pub-1', 'javascript:alert(1)')).rejects.toThrow()
    expect(r.status).toBe('NEEDS_REVIEW')
  })

  test('close-verified: refusé sans ArtitudeArtist', async () => {
    const r = seed({ artitudeArtistId: null })
    await expect(closeAsVerified('pub-1', 'https://maps.google.com/x')).rejects.toThrow()
    expect(r.status).toBe('NEEDS_REVIEW')
  })
})
