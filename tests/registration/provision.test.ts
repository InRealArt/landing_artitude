import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => {
  const rows: Array<Record<string, any>> = []
  const artistRows: Array<Record<string, any>> = []
  const matchLock = (r: any, where: any) =>
    r.id === where.id &&
    (!where.status || (where.status.in ? where.status.in.includes(r.status) : r.status === where.status)) &&
    (!where.OR || where.OR.some((c: any) => (c.gmbLockedUntil === null ? r.gmbLockedUntil == null : r.gmbLockedUntil != null && r.gmbLockedUntil < c.gmbLockedUntil.lt)))
  const prismaMock = {
    artitudeRegistration: {
      findUnique: vi.fn(async ({ where }: any) => rows.find((r) => r.publicId === where.publicId || r.id === where.id) ?? null),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const m = rows.filter((r) => matchLock(r, where))
        m.forEach((r) => Object.assign(r, data))
        return { count: m.length }
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = rows.find((r) => r.id === where.id)!
        Object.assign(row, data)
        return row
      }),
      count: vi.fn(async ({ where }: any) => rows.filter((r) => r.gmbCreatedAt && r.gmbCreatedAt >= where.gmbCreatedAt.gte).length),
    },
    artitudeArtist: {
      update: vi.fn(async ({ where, data }: any) => {
        const a = artistRows.find((x) => x.id === where.id)!
        Object.assign(a, data)
        return a
      }),
    },
  }
  return {
    rows, artistRows, prismaMock,
    searchGoogleLocations: vi.fn(), createLocation: vi.fn(), getLocationMetadata: vi.fn(), addMedia: vi.fn(),
    fetchVerificationOptions: vi.fn(), verifyLocation: vi.fn(), hasVoiceOfMerchant: vi.fn(),
    alertTeam: vi.fn(), sendPendingReviewEmail: vi.fn(), sendVerifiedEmail: vi.fn(), sendVerificationRequestEmail: vi.fn(),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.prismaMock }))
vi.mock('@/lib/gmb/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/gmb/api')>('@/lib/gmb/api')
  return {
    GmbApiError: actual.GmbApiError,
    searchGoogleLocations: h.searchGoogleLocations, createLocation: h.createLocation,
    getLocationMetadata: h.getLocationMetadata, addMedia: h.addMedia,
    fetchVerificationOptions: h.fetchVerificationOptions, verifyLocation: h.verifyLocation,
    hasVoiceOfMerchant: h.hasVoiceOfMerchant,
  }
})
vi.mock('@/lib/registration/notify', () => ({
  alertTeam: h.alertTeam, sendPendingReviewEmail: h.sendPendingReviewEmail, sendVerifiedEmail: h.sendVerifiedEmail,
  sendVerificationRequestEmail: h.sendVerificationRequestEmail,
}))

import { GmbApiError } from '@/lib/gmb/api'
import { finalizeIfVerified, provisionRegistration, uploadPendingPhotos } from '@/lib/registration/provision'

const sleep = vi.fn(async (_ms: number) => {})
const photos = { cover: 'https://r2/cover.jpg', exterior: ['https://r2/ext.jpg'], interior: [], owner: 'https://r2/owner.jpg', artworks: [] }

function makeRow(over: Record<string, any> = {}) {
  return {
    id: 1, publicId: 'pub-1', status: 'CONFIRMED', firstName: 'Ada', lastName: 'L', contactEmail: 'a@b.c', language: 'fr',
    businessName: 'Atelier Ada', businessDescription: 'desc', addressLine: '12 rue des Arts', postalCode: '75003',
    locality: 'Paris', regionCode: 'FR', phone: '0102030405', websiteUri: null, publicAccess: 'HOURS', hours: [],
    photoUrls: photos, artitudeArtistId: 7, gmbRequestId: 'req-1', gmbLocationName: null, gmbVerificationName: null,
    gmbCreatedAt: null, gmbUploadedPhotos: [], gmbAttemptCount: 0, gmbNextAttemptAt: null, gmbLastError: null,
    gmbLockedUntil: null, skipDuplicateCheck: false, reviewReason: null, ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.rows.length = 0
  h.artistRows.length = 0
  h.artistRows.push({ id: 7, googleBusinessProfileUrl: '', isActive: false })
  h.rows.push(makeRow())
  h.searchGoogleLocations.mockResolvedValue([])
  h.createLocation.mockResolvedValue({ name: 'locations/123' })
  h.addMedia.mockResolvedValue(undefined)
  h.fetchVerificationOptions.mockResolvedValue([{ verificationMethod: 'AUTO' }])
  h.verifyLocation.mockResolvedValue({ name: 'locations/123/verifications/9', state: 'PENDING' })
  h.hasVoiceOfMerchant.mockResolvedValue(false)
  h.getLocationMetadata.mockResolvedValue({ mapsUri: 'https://maps.google.com/?cid=1' })
  h.alertTeam.mockResolvedValue(undefined)
  h.sendPendingReviewEmail.mockResolvedValue(undefined)
  h.sendVerifiedEmail.mockResolvedValue(undefined)
  h.sendVerificationRequestEmail.mockResolvedValue(undefined)
})

const row = () => h.rows[0]
const run = () => provisionRegistration('pub-1', { sleep })

describe('échec OAuth et délai de vérification', () => {
  const authErr = () => new GmbApiError('Google OAuth token refresh failed', 401, '', false, true)

  test('échec OAuth: reste CONFIRMED, compteur inchangé, relance demain, pas de NEEDS_REVIEW; signalé au sweep', async () => {
    h.createLocation.mockRejectedValue(authErr())
    const onAuthFailure = vi.fn(async () => {})
    await provisionRegistration('pub-1', { sleep, onAuthFailure })
    expect(row().status).toBe('CONFIRMED')
    expect(row().gmbAttemptCount).toBe(0)
    expect(row().gmbNextAttemptAt).toBeInstanceOf(Date)
    expect(row().gmbLastError).toBe('GmbApiError 401')
    expect(onAuthFailure).toHaveBeenCalledTimes(1)
    expect(h.alertTeam).not.toHaveBeenCalled()
    expect(h.sendPendingReviewEmail).not.toHaveBeenCalled()
  })

  test('échec OAuth sans rappel du sweep (après confirmation): alerte GOOGLE_AUTH directe', async () => {
    h.createLocation.mockRejectedValue(authErr())
    await provisionRegistration('pub-1', { sleep })
    expect(row().status).toBe('CONFIRMED')
    expect(h.alertTeam).toHaveBeenCalledTimes(1)
    expect(h.alertTeam.mock.calls[0][0]).toBe('GOOGLE_AUTH')
  })

  test('échec OAuth sur fetchVerificationOptions: signalé au sweep (rappel), pas d\'alerte directe', async () => {
    Object.assign(row(), { gmbLocationName: 'locations/1', gmbUploadedPhotos: [photos.cover, photos.exterior[0], photos.owner] })
    h.fetchVerificationOptions.mockRejectedValue(authErr())
    const onAuthFailure = vi.fn(async () => {})
    await provisionRegistration('pub-1', { sleep, onAuthFailure })
    expect(row().status).toBe('CONFIRMED')
    expect(onAuthFailure).toHaveBeenCalledTimes(1)
    expect(h.alertTeam).not.toHaveBeenCalled()
  })

  test('échec OAuth pendant l\'envoi de photo: pas de PHOTO_REJECTED, demande réessayable', async () => {
    h.addMedia.mockRejectedValue(authErr())
    const onAuthFailure = vi.fn(async () => {})
    await provisionRegistration('pub-1', { sleep, onAuthFailure })
    expect(row().status).toBe('CONFIRMED')
    expect(onAuthFailure).toHaveBeenCalledTimes(1)
    expect(h.alertTeam).not.toHaveBeenCalled()
  })

  test('uploadPendingPhotos relance l\'erreur OAuth au lieu de la compter comme photo refusée', async () => {
    Object.assign(row(), { gmbLocationName: 'locations/1' })
    h.addMedia.mockRejectedValue(authErr())
    await expect(uploadPendingPhotos(row() as any)).rejects.toMatchObject({ auth: true })
  })

  test('entrée en VERIFICATION_IN_PROGRESS: verificationExpiresAt = maintenant + 60 jours', async () => {
    const t0 = Date.now()
    await run()
    expect(row().status).toBe('VERIFICATION_IN_PROGRESS')
    const delta = (row().verificationExpiresAt as Date).getTime() - t0
    expect(Math.abs(delta - 60 * 24 * 3600_000)).toBeLessThan(5000)
  })

  test('nouvelle entrée après un retry admin: nouveau délai de 60 jours', async () => {
    Object.assign(row(), { gmbLocationName: 'locations/9', verificationExpiresAt: null, gmbCreatedAt: new Date(Date.now() - 100 * 24 * 3600_000) })
    await run()
    expect((row().verificationExpiresAt as Date).getTime()).toBeGreaterThan(Date.now() + 59 * 24 * 3600_000)
  })
})

describe('provisionRegistration', () => {
  test('parcours nominal sans e-mail à l\'artiste', async () => {
    await run()
    expect(h.searchGoogleLocations).toHaveBeenCalledTimes(1)
    expect(h.createLocation).toHaveBeenCalledTimes(1)
    expect(h.addMedia).toHaveBeenCalledTimes(3)
    expect(h.verifyLocation).toHaveBeenCalledWith('locations/123', expect.objectContaining({ method: 'AUTO' }))
    expect(row().status).toBe('VERIFICATION_IN_PROGRESS')
    expect(row().gmbLocationName).toBe('locations/123')
    expect(row().gmbCreatedAt).toBeInstanceOf(Date)
    expect(row().gmbVerificationName).toBe('locations/123/verifications/9')
        expect(row().gmbUploadedPhotos).toEqual([photos.cover, photos.exterior[0], photos.owner])
    expect(row().gmbLockedUntil).toBeNull()
    expect(h.sendPendingReviewEmail).not.toHaveBeenCalled()
    expect(h.sendVerifiedEmail).not.toHaveBeenCalled()
  })

  test('requestId identique à chaque tentative', async () => {
    h.createLocation.mockRejectedValueOnce(new GmbApiError('x', 503, '')).mockResolvedValueOnce({ name: 'locations/123' })
    await run()
    expect(h.createLocation.mock.calls.map((c) => c[1])).toEqual(['req-1', 'req-1'])
  })

  test('verrou: un second appel concurrent ne fait rien', async () => {
    await Promise.all([run(), run()])
    expect(h.createLocation).toHaveBeenCalledTimes(1)
  })

  test('verrou déjà pris: rien', async () => {
    row().gmbLockedUntil = new Date(Date.now() + 60_000)
    await run()
    expect(h.createLocation).not.toHaveBeenCalled()
  })

  test('gmbLocationName déjà présent: pas de seconde création', async () => {
    Object.assign(row(), { gmbLocationName: 'locations/9' })
    await run()
    expect(h.createLocation).not.toHaveBeenCalled()
    expect(h.searchGoogleLocations).not.toHaveBeenCalled()
    expect(h.verifyLocation).toHaveBeenCalledWith('locations/9', expect.anything())
  })

  test('503 puis 200: délais 1 s puis 4 s', async () => {
    h.createLocation
      .mockRejectedValueOnce(new GmbApiError('x', 503, ''))
      .mockRejectedValueOnce(new GmbApiError('x', 503, ''))
      .mockResolvedValueOnce({ name: 'locations/123' })
    await run()
    expect(h.createLocation).toHaveBeenCalledTimes(3)
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 4000])
    expect(row().gmbLocationName).toBe('locations/123')
  })

  test('503 persistant: reste CONFIRMED, lendemain, erreur notée, pas d\'alerte', async () => {
    h.createLocation.mockRejectedValue(new GmbApiError('x', 503, ''))
    await run()
    expect(h.createLocation).toHaveBeenCalledTimes(3)
    expect(row().status).toBe('CONFIRMED')
    expect(row().gmbAttemptCount).toBe(1)
    expect(row().gmbLastError).toContain('503')
    const delta = (row().gmbNextAttemptAt as Date).getTime() - Date.now()
    expect(delta).toBeGreaterThan(23 * 3600_000)
    expect(delta).toBeLessThanOrEqual(24 * 3600_000)
    expect(h.alertTeam).not.toHaveBeenCalled()
    expect(row().gmbLockedUntil).toBeNull()
  })

  test('400 non réessayable: NEEDS_REVIEW, GOOGLE_REJECTED', async () => {
    h.createLocation.mockRejectedValue(new GmbApiError('x', 400, 'bad'))
    await run()
    expect(h.createLocation).toHaveBeenCalledTimes(1)
    expect(row().status).toBe('NEEDS_REVIEW')
    expect(h.alertTeam).toHaveBeenCalledWith('GOOGLE_REJECTED', expect.anything(), expect.any(String))
  })

  test('doublon Google: NEEDS_REVIEW, GOOGLE_DUPLICATE, createLocation jamais appelé', async () => {
    h.searchGoogleLocations.mockResolvedValue([{ title: 'Atelier Ada', storefrontAddress: { postalCode: '75003', addressLines: ['12 rue des Arts'] } }])
    await run()
    expect(h.createLocation).not.toHaveBeenCalled()
    expect(row().status).toBe('NEEDS_REVIEW')
    expect(h.alertTeam).toHaveBeenCalledWith('GOOGLE_DUPLICATE', expect.anything(), undefined)
  })

  test('skipDuplicateCheck: pas de recherche', async () => {
    row().skipDuplicateCheck = true
    await run()
    expect(h.searchGoogleLocations).not.toHaveBeenCalled()
    expect(h.createLocation).toHaveBeenCalled()
  })

  test('plafond de 50 atteint sur 24 h: reste CONFIRMED, pas de création', async () => {
    for (let i = 0; i < 50; i++) h.rows.push(makeRow({ id: 100 + i, publicId: 'x' + i, gmbCreatedAt: new Date(Date.now() - 3600_000) }))
    await run()
    expect(h.createLocation).not.toHaveBeenCalled()
    expect(row().status).toBe('CONFIRMED')
    expect(row().gmbNextAttemptAt).toBeInstanceOf(Date)
  })

  test('photo refusée: fiche créée, autres photos envoyées, URL absente', async () => {
    h.addMedia.mockImplementation(async (_n: string, item: any) => {
      if (item.sourceUrl === photos.exterior[0]) throw new GmbApiError('refused', 400, '', false)
    })
    await run()
    expect(row().gmbLocationName).toBe('locations/123')
    expect(row().gmbUploadedPhotos).toEqual([photos.cover, photos.owner])
    expect(row().status).toBe('VERIFICATION_IN_PROGRESS')
  })

  test('photo déjà envoyée: pas de second envoi', async () => {
    row().gmbUploadedPhotos = [photos.cover]
    await run()
    expect(h.addMedia).toHaveBeenCalledTimes(2)
    expect(h.addMedia.mock.calls.map((c: any[]) => c[1].sourceUrl)).not.toContain(photos.cover)
  })

  test('OFFLINE_VIDEO seulement: NEEDS_REVIEW, NO_VERIFICATION_METHOD, e-mail d\'attente', async () => {
    h.fetchVerificationOptions.mockResolvedValue([{ verificationMethod: 'OFFLINE_VIDEO' }])
    await run()
    expect(h.verifyLocation).not.toHaveBeenCalled()
    expect(row().status).toBe('NEEDS_REVIEW')
    expect(h.alertTeam).toHaveBeenCalledWith('NO_VERIFICATION_METHOD', expect.anything(), undefined)
    expect(h.sendPendingReviewEmail).toHaveBeenCalledTimes(1)
  })

  describe('repli SMS (pas d\'AUTO)', () => {
    const sms = { verificationMethod: 'SMS', phoneNumber: '+33 6 12 34 56 30' }

    test('AUTO proposé en plus du SMS: comportement inchangé', async () => {
      h.fetchVerificationOptions.mockResolvedValue([sms, { verificationMethod: 'AUTO' }])
      await run()
      expect(h.verifyLocation).toHaveBeenCalledWith('locations/123', { method: 'AUTO', languageCode: 'fr' })
      expect(row().status).toBe('VERIFICATION_IN_PROGRESS')
      expect(h.sendVerificationRequestEmail).not.toHaveBeenCalled()
    })

    test('SMS seul: AWAITING_VERIFICATION, jeton haché, e-mail avec le jeton clair, aucun appel verify', async () => {
      h.fetchVerificationOptions.mockResolvedValue([{ verificationMethod: 'EMAIL' }, sms])
      await run()
      expect(h.verifyLocation).not.toHaveBeenCalled()
      expect(row().status).toBe('AWAITING_VERIFICATION')
      expect(h.sendVerificationRequestEmail).toHaveBeenCalledTimes(1)
      const token = h.sendVerificationRequestEmail.mock.calls[0][1] as string
      expect(token.length).toBeGreaterThan(20)
      expect(row().verificationTokenHash).toBe(createHash('sha256').update(token).digest('hex'))
      expect(row().verificationTokenHash).not.toBe(token)
      expect(row().verificationAttempts).toBe(0)
      expect(row().gmbLastError).toBeNull()
      const days = (row().verificationExpiresAt.getTime() - Date.now()) / 86_400_000
      expect(days).toBeGreaterThan(59.9)
      expect(days).toBeLessThanOrEqual(60)
      expect(h.alertTeam).not.toHaveBeenCalled()
    })

    test('ré-entrée après NEEDS_REVIEW + retry: ancienne vérification effacée, compteur et rappel remis à zéro', async () => {
      Object.assign(row(), {
        gmbLocationName: 'locations/123', gmbVerificationName: 'locations/123/verifications/old', verificationAttempts: 10,
        reminderSentAt: new Date('2026-12-01'), verificationTokenHash: 'old-hash', verificationExpiresAt: null,
      })
      h.fetchVerificationOptions.mockResolvedValue([sms])
      await run()
      expect(row().status).toBe('AWAITING_VERIFICATION')
      expect(row().gmbVerificationName).toBeNull()
      expect(row().verificationAttempts).toBe(0)
      expect(row().reminderSentAt).toBeNull()
      expect(row().verificationTokenHash).not.toBe('old-hash')
      expect(row().verificationExpiresAt).toBeInstanceOf(Date)
    })

    test('échec de l\'e-mail: la demande reste CONFIRMED sans jeton, réessayable le lendemain', async () => {
      h.fetchVerificationOptions.mockResolvedValue([sms])
      h.sendVerificationRequestEmail.mockRejectedValue(new Error('brevo'))
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      await run()
      spy.mockRestore()
      expect(row().status).toBe('CONFIRMED')
      expect(row().verificationTokenHash).toBeUndefined()
      expect(row().gmbAttemptCount).toBe(1)
      expect(row().gmbNextAttemptAt).toBeInstanceOf(Date)
      expect(h.alertTeam).not.toHaveBeenCalled()
    })

    test('SMS sans numéro: NEEDS_REVIEW comme avant', async () => {
      h.fetchVerificationOptions.mockResolvedValue([{ verificationMethod: 'SMS' }])
      await run()
      expect(row().status).toBe('NEEDS_REVIEW')
      expect(h.sendVerificationRequestEmail).not.toHaveBeenCalled()
    })
  })

  test('aucune option: NEEDS_REVIEW', async () => {
    h.fetchVerificationOptions.mockResolvedValue([])
    await run()
    expect(row().status).toBe('NEEDS_REVIEW')
  })

  test('hasVoiceOfMerchant déjà vrai à la création: VERIFIED', async () => {
    h.hasVoiceOfMerchant.mockResolvedValue(true)
    await run()
    expect(row().status).toBe('VERIFIED')
  })

  test('échec de alertTeam et sendX: n\'interrompt jamais la machine à états', async () => {
    h.alertTeam.mockRejectedValue(new Error('boom a@b.c'))
    h.sendPendingReviewEmail.mockRejectedValue(new Error('boom'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.fetchVerificationOptions.mockResolvedValue([])
    await expect(run()).resolves.toBeUndefined()
    expect(row().status).toBe('NEEDS_REVIEW')
    expect(JSON.stringify(spy.mock.calls)).not.toContain('a@b.c')
    spy.mockRestore()
  })

  test('ne lève jamais, même si la base échoue', async () => {
    h.prismaMock.artitudeRegistration.findUnique.mockRejectedValueOnce(new Error('db'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(run()).resolves.toBeUndefined()
    spy.mockRestore()
  })

  test('statut autre que CONFIRMED: rien', async () => {
    row().status = 'NEEDS_REVIEW'
    await run()
    expect(h.createLocation).not.toHaveBeenCalled()
  })
})

describe('uploadPendingPhotos', () => {
  test('renvoie les photos refusées', async () => {
    Object.assign(row(), { gmbLocationName: 'locations/123' })
    h.addMedia.mockRejectedValueOnce(new GmbApiError('r', 400, '', false))
    const res = await uploadPendingPhotos(row() as any)
    expect(res.failed).toEqual([photos.cover])
  })
})

describe('finalizeIfVerified', () => {
  beforeEach(() => {
    Object.assign(row(), { status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'locations/123', gmbUploadedPhotos: [photos.cover, photos.exterior[0], photos.owner] })
  })

  test('voice of merchant et mapsUri: VERIFIED, URL écrite, e-mail de fin, isActive inchangé', async () => {
    h.hasVoiceOfMerchant.mockResolvedValue(true)
    expect(await finalizeIfVerified(row() as any)).toBe(true)
    expect(row().status).toBe('VERIFIED')
    expect(h.artistRows[0].googleBusinessProfileUrl).toBe('https://maps.google.com/?cid=1')
    expect(h.artistRows[0].isActive).toBe(false)
    expect(Object.keys(h.prismaMock.artitudeArtist.update.mock.calls[0][0].data)).toEqual(['googleBusinessProfileUrl'])
    expect(h.sendVerifiedEmail).toHaveBeenCalledWith(expect.anything(), 'https://maps.google.com/?cid=1')
  })

  test('sans mapsUri: reste en cours, rien d\'écrit', async () => {
    h.hasVoiceOfMerchant.mockResolvedValue(true)
    h.getLocationMetadata.mockResolvedValue({})
    expect(await finalizeIfVerified(row() as any)).toBe(false)
    expect(row().status).toBe('VERIFICATION_IN_PROGRESS')
    expect(h.artistRows[0].googleBusinessProfileUrl).toBe('')
    expect(h.sendVerifiedEmail).not.toHaveBeenCalled()
  })

  test('hasVoiceOfMerchant faux: reste en cours', async () => {
    expect(await finalizeIfVerified(row() as any)).toBe(false)
    expect(row().status).toBe('VERIFICATION_IN_PROGRESS')
  })

  test('photo encore refusée: alerte PHOTO_REJECTED, VERIFIED quand même', async () => {
    h.hasVoiceOfMerchant.mockResolvedValue(true)
    row().gmbUploadedPhotos = []
    h.addMedia.mockImplementation(async (_n: string, item: any) => {
      if (item.sourceUrl === photos.owner) throw new GmbApiError('r', 400, '', false)
    })
    expect(await finalizeIfVerified(row() as any)).toBe(true)
    expect(row().status).toBe('VERIFIED')
    expect(h.alertTeam).toHaveBeenCalledWith('PHOTO_REJECTED', expect.anything(), expect.stringContaining(photos.owner))
  })

  test('échec de sendVerifiedEmail: reste VERIFIED', async () => {
    h.hasVoiceOfMerchant.mockResolvedValue(true)
    h.sendVerifiedEmail.mockRejectedValue(new Error('x'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await finalizeIfVerified(row() as any)).toBe(true)
    expect(row().status).toBe('VERIFIED')
    spy.mockRestore()
  })
})
