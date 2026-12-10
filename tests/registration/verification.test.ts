import { beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => {
  const rows: Array<Record<string, any>> = []
  const cond = (value: any, c: any): boolean => {
    if (c === null) return value == null
    if (c instanceof Date || typeof c !== 'object') return value === c
    return !('lt' in c) || (value != null && value < c.lt)
  }
  const match = (r: any, where: any = {}) => Object.entries(where).every(([k, v]) => cond(r[k], v))
  const apply = (row: any, data: any) =>
    Object.entries(data).forEach(([k, v]: [string, any]) => {
      row[k] = v && typeof v === 'object' && 'increment' in v ? (row[k] ?? 0) + v.increment : v
    })
  const prismaMock = {
    artitudeRegistration: {
      findUnique: vi.fn(async ({ where }: any) =>
        rows.find((r) => (where.id !== undefined ? r.id === where.id : r.verificationTokenHash === where.verificationTokenHash)) ?? null),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const m = rows.filter((r) => match(r, where))
        m.forEach((r) => apply(r, data))
        return { count: m.length }
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = rows.find((r) => r.id === where.id)!
        apply(row, data)
        return row
      }),
    },
    artitudeArtist: { update: vi.fn() },
  }
  return {
    rows, prismaMock,
    fetchVerificationOptions: vi.fn(), verifyLocation: vi.fn(), completeVerification: vi.fn(), listVerifications: vi.fn(),
    hasVoiceOfMerchant: vi.fn(), getLocationMetadata: vi.fn(),
    alertTeam: vi.fn(), sendPendingReviewEmail: vi.fn(), sendVerifiedEmail: vi.fn(), sendVerificationRequestEmail: vi.fn(),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.prismaMock }))
vi.mock('@/lib/gmb/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/gmb/api')>('@/lib/gmb/api')
  return {
    GmbApiError: actual.GmbApiError,
    fetchVerificationOptions: h.fetchVerificationOptions, verifyLocation: h.verifyLocation,
    completeVerification: h.completeVerification, listVerifications: h.listVerifications, hasVoiceOfMerchant: h.hasVoiceOfMerchant,
    getLocationMetadata: h.getLocationMetadata,
    searchGoogleLocations: vi.fn(), createLocation: vi.fn(), addMedia: vi.fn(),
  }
})
vi.mock('@/lib/registration/notify', () => ({
  alertTeam: h.alertTeam, sendPendingReviewEmail: h.sendPendingReviewEmail, sendVerifiedEmail: h.sendVerifiedEmail,
  sendVerificationRequestEmail: h.sendVerificationRequestEmail,
}))

import { GmbApiError } from '@/lib/gmb/api'
import { hashToken } from '@/lib/registration/tokens'
import { loadVerificationContext, maskPhone, startVerification, submitCode } from '@/lib/registration/verification'

const TOKEN = 'plain-token'
const NOW = new Date('2026-12-09T10:00:00Z')
const FULL_PHONE = '+33612345630'

function makeRow(over: Record<string, any> = {}) {
  return {
    id: 1, publicId: 'pub-1', status: 'AWAITING_VERIFICATION', firstName: 'Ada', lastName: 'L', contactEmail: 'a@b.c',
    language: 'fr', businessName: 'Atelier Ada', phone: FULL_PHONE, gmbLocationName: 'locations/123',
    gmbVerificationName: null, verificationTokenHash: hashToken(TOKEN),
    verificationExpiresAt: new Date(NOW.getTime() + 30 * 86400000), verificationAttempts: 0, reviewReason: null,
    gmbLastError: null, artitudeArtistId: 7, ...over,
  }
}
const row = () => h.rows[0]
const smsOption = { verificationMethod: 'SMS', phoneNumber: '+33 6 12 34 56 30' }
const wrongPin = () => new GmbApiError('bad pin', 400, '{"error":{"status":"INVALID_ARGUMENT"}}')

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  h.rows.length = 0
  h.rows.push(makeRow())
  h.fetchVerificationOptions.mockResolvedValue([{ verificationMethod: 'EMAIL' }, smsOption])
  h.verifyLocation.mockResolvedValue({ name: 'locations/123/verifications/9', state: 'PENDING' })
  h.completeVerification.mockResolvedValue({ state: 'COMPLETED' })
  h.hasVoiceOfMerchant.mockResolvedValue(false)
  h.getLocationMetadata.mockResolvedValue({ mapsUri: 'https://maps.google.com/?cid=1' })
  h.alertTeam.mockResolvedValue(undefined)
  h.sendPendingReviewEmail.mockResolvedValue(undefined)
  h.sendVerifiedEmail.mockResolvedValue(undefined)
})

describe('maskPhone', () => {
  test('ne montre que le préfixe pays et les deux derniers chiffres', () => {
    expect(maskPhone('+33 6 12 34 56 30')).toBe('+33 •• •• •• 30')
    expect(maskPhone('0612345630')).toBe('•• •• •• 30')
    expect(maskPhone('12')).toBe('••')
  })
})

describe('loadVerificationContext', () => {
  test('jeton inconnu : INVALID', async () => {
    expect(await loadVerificationContext('autre')).toEqual({ state: 'INVALID' })
  })
  test('jeton expiré : EXPIRED', async () => {
    row().verificationExpiresAt = new Date(NOW.getTime() - 1000)
    expect(await loadVerificationContext(TOKEN)).toEqual({ state: 'EXPIRED' })
  })
  test('START avec nom et téléphone masqué, jamais le numéro complet ni un identifiant Google', async () => {
    const ctx = await loadVerificationContext(TOKEN)
    expect(ctx).toEqual({ state: 'START', businessName: 'Atelier Ada', maskedPhone: '+33 •• •• •• 30' })
    expect(JSON.stringify(ctx)).not.toContain('locations/')
    expect(JSON.stringify(ctx)).not.toContain(FULL_PHONE)
    expect(h.fetchVerificationOptions).not.toHaveBeenCalled()
  })
  test('ENTER_CODE quand une vérification est lancée', async () => {
    row().gmbVerificationName = 'locations/123/verifications/9'
    expect((await loadVerificationContext(TOKEN)).state).toBe('ENTER_CODE')
  })
  test.each(['VERIFICATION_IN_PROGRESS', 'VERIFIED'])('DONE pour %s', async (status) => {
    row().status = status
    expect(await loadVerificationContext(TOKEN)).toEqual({ state: 'DONE' })
  })
  test('plafond atteint : TOO_MANY, et NEEDS_REVIEW pour cette raison aussi', async () => {
    row().verificationAttempts = 10
    expect((await loadVerificationContext(TOKEN)).state).toBe('TOO_MANY')
    row().status = 'NEEDS_REVIEW'
    row().reviewReason = 'VERIFICATION_ATTEMPTS_EXCEEDED'
    expect((await loadVerificationContext(TOKEN)).state).toBe('TOO_MANY')
  })
  test('revue manuelle pour une autre raison : IN_REVIEW, y compris sur les deux actions, sans appel Google', async () => {
    row().status = 'NEEDS_REVIEW'
    row().reviewReason = 'NO_VERIFICATION_METHOD'
    expect(await loadVerificationContext(TOKEN)).toEqual({ state: 'IN_REVIEW' })
    expect(await startVerification(TOKEN)).toEqual({ outcome: 'IN_REVIEW' })
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'IN_REVIEW' })
    expect(h.fetchVerificationOptions).not.toHaveBeenCalled()
    expect(h.completeVerification).not.toHaveBeenCalled()
  })
  test('demande rejetée : INVALID', async () => {
    row().status = 'REJECTED'
    expect(await loadVerificationContext(TOKEN)).toEqual({ state: 'INVALID' })
  })
})

describe('startVerification', () => {
  test('jeton inconnu ou expiré : aucun appel Google', async () => {
    expect(await startVerification('autre')).toEqual({ outcome: 'INVALID' })
    row().verificationExpiresAt = new Date(NOW.getTime() - 1000)
    expect(await startVerification(TOKEN)).toEqual({ outcome: 'EXPIRED' })
    expect(h.fetchVerificationOptions).not.toHaveBeenCalled()
    expect(h.verifyLocation).not.toHaveBeenCalled()
  })

  test('envoie le SMS au numéro renvoyé par Google et mémorise la vérification', async () => {
    expect(await startVerification(TOKEN)).toEqual({ outcome: 'SENT' })
    expect(h.fetchVerificationOptions).toHaveBeenCalledWith('locations/123', 'fr')
    expect(h.verifyLocation).toHaveBeenCalledWith('locations/123', { method: 'SMS', languageCode: 'fr', phoneNumber: smsOption.phoneNumber })
    expect(row().gmbVerificationName).toBe('locations/123/verifications/9')
    expect(row().verificationAttempts).toBe(1)
    expect(row().status).toBe('AWAITING_VERIFICATION')
  })

  test('renvoi : nouvelle vérification, compteur incrémenté', async () => {
    await startVerification(TOKEN)
    h.verifyLocation.mockResolvedValue({ name: 'locations/123/verifications/10' })
    expect(await startVerification(TOKEN)).toEqual({ outcome: 'SENT' })
    expect(row().gmbVerificationName).toBe('locations/123/verifications/10')
    expect(row().verificationAttempts).toBe(2)
  })

  test('ni AUTO ni SMS : NO_SMS_OPTION, aucun envoi, la demande reste en attente (réessai possible), opération comptée', async () => {
    h.fetchVerificationOptions.mockResolvedValue([{ verificationMethod: 'EMAIL' }, { verificationMethod: 'SMS' }, { verificationMethod: 'OFFLINE_VIDEO' }])
    expect(await startVerification(TOKEN)).toEqual({ outcome: 'NO_SMS_OPTION' })
    expect(h.verifyLocation).not.toHaveBeenCalled()
    expect(row().status).toBe('AWAITING_VERIFICATION')
    expect(row().verificationAttempts).toBe(1)
    expect(h.alertTeam).not.toHaveBeenCalled()
  })

  test('AUTO apparue (SMS disparu) : AUTO lancée, aucun SMS, VERIFICATION_IN_PROGRESS, expiration +60 j', async () => {
    h.fetchVerificationOptions.mockResolvedValue([{ verificationMethod: 'AUTO' }, { verificationMethod: 'OFFLINE_VIDEO' }])
    expect(await startVerification(TOKEN)).toEqual({ outcome: 'AUTO_STARTED' })
    expect(h.verifyLocation).toHaveBeenCalledTimes(1)
    expect(h.verifyLocation).toHaveBeenCalledWith('locations/123', { method: 'AUTO', languageCode: 'fr' })
    expect(row().status).toBe('VERIFICATION_IN_PROGRESS')
    expect(row().gmbVerificationName).toBe('locations/123/verifications/9')
    expect(row().verificationAttempts).toBe(1)
    const days = (row().verificationExpiresAt.getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(59.9)
    expect(row().isActive).toBeUndefined()
  })

  test('AUTO prime sur SMS quand les deux sont proposés', async () => {
    h.fetchVerificationOptions.mockResolvedValue([smsOption, { verificationMethod: 'AUTO' }])
    expect(await startVerification(TOKEN)).toEqual({ outcome: 'AUTO_STARTED' })
    expect(h.verifyLocation.mock.calls[0][1].method).toBe('AUTO')
  })

  test('AUTO : le plafond d’opérations s’applique, Google non appelé', async () => {
    row().verificationAttempts = 10
    h.fetchVerificationOptions.mockResolvedValue([{ verificationMethod: 'AUTO' }])
    expect(await startVerification(TOKEN)).toEqual({ outcome: 'TOO_MANY_ATTEMPTS' })
    expect(h.verifyLocation).not.toHaveBeenCalled()
  })

  test('SMS déjà lancé puis AUTO apparue : le code saisi reste valable (submitCode inchangé)', async () => {
    row().gmbVerificationName = 'locations/123/verifications/9'
    h.fetchVerificationOptions.mockResolvedValue([{ verificationMethod: 'AUTO' }])
    expect((await loadVerificationContext(TOKEN)).state).toBe('ENTER_CODE')
    expect((await submitCode(TOKEN, '123456')).outcome).toBe('COMPLETED')
    expect(h.fetchVerificationOptions).not.toHaveBeenCalled()
  })

  test('plafond de 10 opérations : TOO_MANY_ATTEMPTS, NEEDS_REVIEW, alerte, Google non appelé', async () => {
    row().verificationAttempts = 10
    expect(await startVerification(TOKEN)).toEqual({ outcome: 'TOO_MANY_ATTEMPTS' })
    expect(h.fetchVerificationOptions).not.toHaveBeenCalled()
    expect(row().status).toBe('NEEDS_REVIEW')
    expect(row().reviewReason).toBe('VERIFICATION_ATTEMPTS_EXCEEDED')
    expect(h.alertTeam).toHaveBeenCalledWith('VERIFICATION_ATTEMPTS_EXCEEDED', expect.anything(), expect.any(String))
    expect(h.sendPendingReviewEmail).toHaveBeenCalled()
  })

  test('déjà vérifié : ALREADY_DONE', async () => {
    row().status = 'VERIFICATION_IN_PROGRESS'
    expect(await startVerification(TOKEN)).toEqual({ outcome: 'ALREADY_DONE' })
    expect(h.verifyLocation).not.toHaveBeenCalled()
  })

  test('erreur Google : ERROR, la demande reste en attente, rien dans les journaux sauf le nom', async () => {
    h.verifyLocation.mockRejectedValue(new GmbApiError('boom +33612345630', 503, 'x'))
    expect(await startVerification(TOKEN)).toEqual({ outcome: 'ERROR' })
    expect(row().status).toBe('AWAITING_VERIFICATION')
    expect(JSON.stringify((console.error as any).mock.calls)).not.toContain('33612345630')
  })
})

describe('submitCode', () => {
  beforeEach(() => {
    row().gmbVerificationName = 'locations/123/verifications/9'
  })

  test.each(['12345', '1234567', 'abcdef', '12 345', ''])('code mal formé « %s » : aucun appel Google', async (pin) => {
    expect(await submitCode(TOKEN, pin)).toEqual({ outcome: 'INVALID_CODE_FORMAT' })
    expect(h.completeVerification).not.toHaveBeenCalled()
    expect(row().verificationAttempts).toBe(0)
  })

  test('jeton inconnu ou expiré : aucun appel Google', async () => {
    expect(await submitCode('autre', '123456')).toEqual({ outcome: 'INVALID' })
    row().verificationExpiresAt = new Date(NOW.getTime() - 1000)
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'EXPIRED' })
    expect(h.completeVerification).not.toHaveBeenCalled()
  })

  test('aucun SMS demandé : NOT_STARTED', async () => {
    row().gmbVerificationName = null
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'NOT_STARTED' })
    expect(h.completeVerification).not.toHaveBeenCalled()
  })

  test('bon code : VERIFICATION_IN_PROGRESS, publication encore en attente', async () => {
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'COMPLETED', published: false })
    expect(h.completeVerification).toHaveBeenCalledWith('locations/123/verifications/9', '123456')
    expect(row().status).toBe('VERIFICATION_IN_PROGRESS')
    expect(h.prismaMock.artitudeArtist.update).not.toHaveBeenCalled()
  })

  test('bon code et fiche déjà publiable : finalisée, isActive jamais touché', async () => {
    h.hasVoiceOfMerchant.mockResolvedValue(true)
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'COMPLETED', published: true })
    expect(row().status).toBe('VERIFIED')
    const data = h.prismaMock.artitudeArtist.update.mock.calls[0][0].data
    expect(data).toEqual({ googleBusinessProfileUrl: 'https://maps.google.com/?cid=1' })
    expect(data).not.toHaveProperty('isActive')
  })

  test('erreur lors de la finalisation immédiate : le code reste accepté', async () => {
    h.hasVoiceOfMerchant.mockRejectedValue(new GmbApiError('x', 503, ''))
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'COMPLETED', published: false })
    expect(row().status).toBe('VERIFICATION_IN_PROGRESS')
  })

  test('mauvais code : WRONG_CODE, compteur +1, le code n’est jamais journalisé ni stocké', async () => {
    h.completeVerification.mockRejectedValue(wrongPin())
    expect(await submitCode(TOKEN, '654321')).toEqual({ outcome: 'WRONG_CODE' })
    expect(row().verificationAttempts).toBe(1)
    expect(row().status).toBe('AWAITING_VERIFICATION')
    expect(JSON.stringify((console.error as any).mock.calls)).not.toContain('654321')
    expect(JSON.stringify(row())).not.toContain('654321')
  })

  test.each(['FAILED', 'PENDING'])('Google répond 200 avec l’état %s : WRONG_CODE, aucune bascule', async (state) => {
    h.completeVerification.mockResolvedValue({ state })
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'WRONG_CODE' })
    expect(row().status).toBe('AWAITING_VERIFICATION')
    expect(row().verificationAttempts).toBe(1)
  })

  test('200 sans état, vérification COMPLETED dans la liste Google : code accepté', async () => {
    h.completeVerification.mockResolvedValue({})
    h.listVerifications.mockResolvedValue([{ name: 'locations/123/verifications/9', state: 'COMPLETED' }])
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'COMPLETED', published: false })
    expect(h.listVerifications).toHaveBeenCalledWith('locations/123')
    expect(row().status).toBe('VERIFICATION_IN_PROGRESS')
  })

  test.each([
    ['encore PENDING', [{ name: 'locations/123/verifications/9', state: 'PENDING' }]],
    ['absente (seule une autre est COMPLETED)', [{ name: 'locations/123/verifications/8', state: 'COMPLETED' }]],
  ])('200 sans état, vérification %s : WRONG_CODE, aucune bascule', async (_label, list) => {
    h.completeVerification.mockResolvedValue({})
    h.listVerifications.mockResolvedValue(list)
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'WRONG_CODE' })
    expect(row().status).toBe('AWAITING_VERIFICATION')
  })

  test('200 sans état et liste indisponible : ERROR, aucune bascule', async () => {
    h.completeVerification.mockResolvedValue({})
    h.listVerifications.mockRejectedValue(new GmbApiError('x', 503, ''))
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'ERROR' })
    expect(row().status).toBe('AWAITING_VERIFICATION')
  })

  test('le mauvais code qui atteint le plafond : TOO_MANY_ATTEMPTS et NEEDS_REVIEW', async () => {
    row().verificationAttempts = 9
    h.completeVerification.mockRejectedValue(wrongPin())
    expect(await submitCode(TOKEN, '654321')).toEqual({ outcome: 'TOO_MANY_ATTEMPTS' })
    expect(row().status).toBe('NEEDS_REVIEW')
    expect(row().reviewReason).toBe('VERIFICATION_ATTEMPTS_EXCEEDED')
    expect(h.alertTeam).toHaveBeenCalledTimes(1)
  })

  test('plafond déjà atteint : Google non appelé', async () => {
    row().verificationAttempts = 10
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'TOO_MANY_ATTEMPTS' })
    expect(h.completeVerification).not.toHaveBeenCalled()
  })

  test('erreur Google réessayable : ERROR sans changer de statut', async () => {
    h.completeVerification.mockRejectedValue(new GmbApiError('x', 503, ''))
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'ERROR' })
    expect(row().status).toBe('AWAITING_VERIFICATION')
  })

  test('déjà vérifié : ALREADY_DONE', async () => {
    row().status = 'VERIFIED'
    expect(await submitCode(TOKEN, '123456')).toEqual({ outcome: 'ALREADY_DONE' })
    expect(h.completeVerification).not.toHaveBeenCalled()
  })
})
