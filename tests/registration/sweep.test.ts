import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => {
  const rows: Array<Record<string, any>> = []
  const time = (v: any) => (v instanceof Date ? v.getTime() : v)
  const cond = (value: any, c: any): boolean => {
    if (c === null) return value == null
    if (c instanceof Date || typeof c !== 'object') return time(value) === time(c)
    if ('path' in c) return (c.path as string[]).reduce((v: any, k) => v?.[k], value) === c.equals
    if ('in' in c) return c.in.includes(value)
    if ('not' in c) return !cond(value, c.not)
    return (
      (!('lt' in c) || (value != null && time(value) < time(c.lt))) &&
      (!('lte' in c) || (value != null && time(value) <= time(c.lte))) &&
      (!('gte' in c) || (value != null && time(value) >= time(c.gte)))
    )
  }
  const match = (r: any, where: any = {}): boolean =>
    Object.entries(where).every(([k, v]) => (k === 'OR' ? (v as any[]).some((w) => match(r, w)) : cond(r[k], v)))
  const prismaMock = {
    artitudeRegistration: {
      findMany: vi.fn(async ({ where, take }: any) => rows.filter((r) => match(r, where)).slice(0, take)),
      findFirst: vi.fn(async ({ where }: any) => rows.find((r) => match(r, where)) ?? null),
      count: vi.fn(async ({ where }: any) => rows.filter((r) => match(r, where)).length),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const m = rows.filter((r) => match(r, where))
        m.forEach((r) => Object.assign(r, data))
        return { count: m.length }
      }),
      deleteMany: vi.fn(async ({ where }: any) => {
        const m = rows.filter((r) => match(r, where))
        m.forEach((r) => rows.splice(rows.indexOf(r), 1))
        return { count: m.length }
      }),
    },
  }
  return {
    rows, prismaMock,
    provisionRegistration: vi.fn(), finalizeIfVerified: vi.fn(), startAutoVerification: vi.fn(), fetchVerificationOptions: vi.fn(),
    deleteR2Keys: vi.fn(), alertTeam: vi.fn(), sendPendingReviewEmail: vi.fn(), sendVerificationRequestEmail: vi.fn(),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.prismaMock }))
vi.mock('@/lib/r2-client', () => ({ deleteR2Keys: h.deleteR2Keys }))
vi.mock('@/lib/registration/provision', () => ({
  provisionRegistration: h.provisionRegistration, finalizeIfVerified: h.finalizeIfVerified, startAutoVerification: h.startAutoVerification,
}))
vi.mock('@/lib/gmb/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/gmb/api')>('@/lib/gmb/api')
  return { GmbApiError: actual.GmbApiError, fetchVerificationOptions: h.fetchVerificationOptions }
})
vi.mock('@/lib/registration/notify', () => ({
  alertTeam: h.alertTeam, sendPendingReviewEmail: h.sendPendingReviewEmail, sendVerificationRequestEmail: h.sendVerificationRequestEmail,
}))

import { GmbApiError } from '@/lib/gmb/api'
import { runDailySweep } from '@/lib/registration/sweep'
import { GET } from '@/app/api/cron/registrations/route'

const NOW = new Date('2026-12-09T06:00:00Z')
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 3600 * 1000)
let nextId = 1
const reg = (o: Record<string, any>) => {
  const r = {
    id: nextId++, publicId: 'pub-' + nextId, status: 'CONFIRMED', reviewReason: null,
    firstName: 'A', lastName: 'B', contactEmail: 'a@b.c', language: 'fr', businessName: 'X',
    createdAt: daysAgo(1), confirmedAt: daysAgo(1), gmbLocationName: null, gmbCreatedAt: null,
    gmbNextAttemptAt: null, gmbLastError: null, ...o,
  }
  h.rows.push(r)
  return r
}

beforeEach(() => {
  h.rows.length = 0
  nextId = 1
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'true')
  vi.stubEnv('CRON_SECRET', 'topsecret')
  vi.stubEnv('R2_PUBLIC_URL', 'https://r2.test')
  h.provisionRegistration.mockResolvedValue(undefined)
  h.finalizeIfVerified.mockResolvedValue(false)
  h.deleteR2Keys.mockResolvedValue(undefined)
  h.alertTeam.mockResolvedValue(undefined)
  h.sendPendingReviewEmail.mockResolvedValue(undefined)
  h.sendVerificationRequestEmail.mockResolvedValue(undefined)
  h.fetchVerificationOptions.mockResolvedValue([])
  h.startAutoVerification.mockImplementation(async (r: any) => {
    r.status = 'VERIFICATION_IN_PROGRESS'
    return true
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const call = (auth?: string) =>
  GET(new Request('http://x/api/cron/registrations', { headers: auth ? { authorization: auth } : {} }) as never)

describe('route', () => {
  test('sans secret: 401', async () => {
    expect((await call()).status).toBe(401)
    expect((await call('Bearer wrong')).status).toBe(401)
    vi.stubEnv('CRON_SECRET', '')
    expect((await call('Bearer ')).status).toBe(401)
    expect(h.prismaMock.artitudeRegistration.findMany).not.toHaveBeenCalled()
  })

  test('drapeau off: aucun traitement', async () => {
    vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'false')
    reg({ gmbNextAttemptAt: daysAgo(0) })
    const res = await call('Bearer topsecret')
    expect(res.status).toBe(200)
    expect(h.provisionRegistration).not.toHaveBeenCalled()
    expect(h.prismaMock.artitudeRegistration.findMany).not.toHaveBeenCalled()
  })

  test('secret valide: compteurs seulement', async () => {
    const r = reg({ gmbNextAttemptAt: daysAgo(0) })
    const res = await call('Bearer topsecret')
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.retried).toBe(1)
    expect(JSON.stringify(body)).not.toContain(r.publicId)
  })
})

describe('runDailySweep', () => {
  test('CONFIRMED échu: nouvelle tentative', async () => {
    const due = reg({ gmbNextAttemptAt: daysAgo(0) })
    reg({ gmbNextAttemptAt: new Date(NOW.getTime() + 3 * 3600_000) })
    const report = await runDailySweep(NOW)
    expect(h.provisionRegistration).toHaveBeenCalledTimes(1)
    expect(h.provisionRegistration).toHaveBeenCalledWith(due.publicId, expect.anything())
    expect(report.retried).toBe(1)
  })

  test('7 échecs consécutifs (compteur remis à zéro par retry): NEEDS_REVIEW, alerte PERSISTENT_FAILURE une seule fois', async () => {
    const r = reg({ confirmedAt: daysAgo(8), gmbLastError: 'GmbApiError 503', gmbAttemptCount: 7, gmbNextAttemptAt: daysAgo(0) })
    const report = await runDailySweep(NOW)
    expect(r.status).toBe('NEEDS_REVIEW')
    expect(r.reviewReason).toBe('PERSISTENT_FAILURE')
    expect(h.alertTeam).toHaveBeenCalledTimes(1)
    expect(h.alertTeam.mock.calls[0][0]).toBe('PERSISTENT_FAILURE')
    expect(h.provisionRegistration).not.toHaveBeenCalled()
    expect(report.escalated).toBe(1)
    await runDailySweep(NOW)
    expect(h.alertTeam).toHaveBeenCalledTimes(1)
  })

  test('file bloquée par le plafond: alerte DAILY_CAP une seule par passage', async () => {
    for (let i = 0; i < 50; i++) reg({ status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'l/' + i, gmbCreatedAt: daysAgo(0.2) })
    reg({ gmbNextAttemptAt: daysAgo(0) })
    reg({ gmbNextAttemptAt: new Date(NOW.getTime() + 3600_000) })
    const report = await runDailySweep(NOW)
    const caps = h.alertTeam.mock.calls.filter((c) => c[0] === 'DAILY_CAP')
    expect(caps).toHaveLength(1)
    expect(report.dailyCapAlert).toBe(true)
  })

  test('sous le plafond: pas d alerte DAILY_CAP', async () => {
    reg({ status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'l/1', gmbCreatedAt: daysAgo(0.2) })
    reg({ gmbNextAttemptAt: daysAgo(0) })
    await runDailySweep(NOW)
    expect(h.alertTeam).not.toHaveBeenCalled()
  })

  test('PENDING_CONFIRMATION depuis 30 jours: ligne et photos R2 supprimées', async () => {
    const r = reg({ status: 'PENDING_CONFIRMATION', createdAt: daysAgo(30), confirmedAt: null })
    const report = await runDailySweep(NOW)
    expect(h.rows).toHaveLength(0)
    expect(h.deleteR2Keys).toHaveBeenCalledWith('ARTITUDE/' + r.publicId + '/', expect.any(Set), expect.any(Date))
    expect(h.deleteR2Keys).toHaveBeenCalledWith('artists/' + r.publicId + '/', expect.any(Set), expect.any(Date))
    expect(report.purged).toBe(1)
  })

  test('purge: supprime le dossier r2Folder de photoUrls', async () => {
    reg({ status: 'PENDING_CONFIRMATION', createdAt: daysAgo(30), confirmedAt: null, photoUrls: { r2Folder: 'Jean Dupont' } })
    await runDailySweep(NOW)
    expect(h.deleteR2Keys.mock.calls.map((c) => c[0])).toEqual(['ARTITUDE/Jean Dupont/', 'artists/Jean Dupont/'])
  })

  test('purge: deux demandes de même nom (la seconde suffixée), chacune ne supprime que son propre dossier', async () => {
    // Invariant : le dossier n'a été attribué qu'à cette demande (il était vide à sa création), donc le purger est sûr.
    reg({ status: 'PENDING_CONFIRMATION', createdAt: daysAgo(40), confirmedAt: null, photoUrls: { r2Folder: 'Jean Dupont' } })
    reg({ status: 'PENDING_CONFIRMATION', createdAt: daysAgo(5), confirmedAt: null, confirmationExpiresAt: daysAgo(-2), photoUrls: { r2Folder: 'Jean Dupont (abcd)' } })
    await runDailySweep(NOW)
    const calls = h.deleteR2Keys.mock.calls.map((c) => c[0])
    expect(calls).toEqual(['ARTITUDE/Jean Dupont/', 'artists/Jean Dupont/'])
    expect(calls.some((c) => String(c).includes('(abcd)'))).toBe(false)
    expect(h.rows).toHaveLength(1)
  })

  test('purge: seuls les fichiers enregistrés (URL décodées) et antérieurs à createdAt + 10 min sont visés', async () => {
    const r = reg({
      status: 'PENDING_CONFIRMATION', createdAt: daysAgo(30), confirmedAt: null,
      photoUrls: {
        r2Folder: 'Jean Dupont', cover: 'https://r2.test/ARTITUDE/Jean Dupont/cover/main.jpg',
        exterior: ['https://r2.test/ARTITUDE/Jean%20Dupont/exterior/1.png'], interior: [], owner: 'https://r2.test/ARTITUDE/Jean Dupont/owner/main.jpg', artworks: [],
      },
      artistImageUrl: 'https://r2.test/artists/Jean Dupont/Jean Dupont.webp',
    })
    await runDailySweep(NOW)
    const [photoCall, artistCall] = h.deleteR2Keys.mock.calls
    expect(photoCall[0]).toBe('ARTITUDE/Jean Dupont/')
    expect(artistCall[0]).toBe('artists/Jean Dupont/')
    for (const call of [photoCall, artistCall]) {
      expect(call[1]).toBeInstanceOf(Set)
      expect(call[2]).toEqual(new Date(r.createdAt.getTime() + 10 * 60_000))
    }
    expect([...photoCall[1]]).toEqual(expect.arrayContaining([
      'ARTITUDE/Jean Dupont/cover/main.jpg', 'ARTITUDE/Jean Dupont/exterior/1.png', 'ARTITUDE/Jean Dupont/owner/main.jpg', 'artists/Jean Dupont/Jean Dupont.webp',
    ]))
  })

  test('purge: dossier partagé avec une autre demande: aucune suppression R2, alerte, ligne supprimée', async () => {
    const old = reg({ status: 'PENDING_CONFIRMATION', createdAt: daysAgo(40), confirmedAt: null, photoUrls: { r2Folder: 'Jean Dupont' } })
    const other = reg({ status: 'CONFIRMED', createdAt: daysAgo(3), photoUrls: { r2Folder: 'Jean Dupont' } })
    const report = await runDailySweep(NOW)
    expect(h.deleteR2Keys).not.toHaveBeenCalled()
    expect(h.alertTeam).toHaveBeenCalledWith('R2_PURGE_SKIPPED', expect.objectContaining({ id: old.id }), expect.stringContaining('Jean Dupont'))
    expect(h.rows).toEqual([other])
    expect(report.purged).toBe(1)
  })

  test('PENDING_CONFIRMATION depuis 29 jours: conservé', async () => {
    reg({ status: 'PENDING_CONFIRMATION', createdAt: daysAgo(29), confirmedAt: null })
    await runDailySweep(NOW)
    expect(h.rows).toHaveLength(1)
    expect(h.deleteR2Keys).not.toHaveBeenCalled()
  })

  test('échec R2: la ligne est conservée pour un nouvel essai', async () => {
    reg({ status: 'PENDING_CONFIRMATION', createdAt: daysAgo(31), confirmedAt: null })
    h.deleteR2Keys.mockRejectedValue(new Error('boom a@b.c'))
    await runDailySweep(NOW)
    expect(h.rows).toHaveLength(1)
    expect(JSON.stringify((console.error as any).mock.calls)).not.toContain('a@b.c')
  })

  test('VERIFICATION_IN_PROGRESS: appelle finalizeIfVerified', async () => {
    const r = reg({ status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'l/1', gmbCreatedAt: daysAgo(3) })
    await runDailySweep(NOW)
    expect(h.finalizeIfVerified).toHaveBeenCalledWith(expect.objectContaining({ id: r.id }))
  })

  test('VERIFICATION_IN_PROGRESS avec hasVoiceOfMerchant vrai et mapsUri: VERIFIED', async () => {
    const r = reg({ status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'l/1', gmbCreatedAt: daysAgo(3) })
    h.finalizeIfVerified.mockImplementation(async (x: any) => { x.status = 'VERIFIED'; return true })
    const report = await runDailySweep(NOW)
    expect(r.status).toBe('VERIFIED')
    expect(report.verified).toBe(1)
    expect(h.alertTeam).not.toHaveBeenCalled()
  })

  test('60 jours sans VERIFIED: NEEDS_REVIEW, alerte NEVER_VERIFIED, aucune suppression Google', async () => {
    const r = reg({ status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'l/1', gmbCreatedAt: daysAgo(60) })
    const report = await runDailySweep(NOW)
    expect(r.status).toBe('NEEDS_REVIEW')
    expect(r.reviewReason).toBe('NEVER_VERIFIED')
    expect(h.alertTeam).toHaveBeenCalledTimes(1)
    expect(h.alertTeam.mock.calls[0][0]).toBe('NEVER_VERIFIED')
    expect(report.neverVerified).toBe(1)
    await runDailySweep(NOW)
    expect(h.alertTeam).toHaveBeenCalledTimes(1)
  })

  test('59 jours: pas encore d escalade', async () => {
    const r = reg({ status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'l/1', gmbCreatedAt: daysAgo(59) })
    await runDailySweep(NOW)
    expect(r.status).toBe('VERIFICATION_IN_PROGRESS')
  })

  test('finalizeIfVerified lève une erreur sur une demande: les suivantes sont traitées', async () => {
    reg({ status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'l/1', gmbCreatedAt: daysAgo(3) })
    const second = reg({ status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'l/2', gmbCreatedAt: daysAgo(3) })
    h.finalizeIfVerified.mockRejectedValueOnce(new Error('secret a@b.c')).mockImplementation(async (x: any) => { x.status = 'VERIFIED'; return true })
    const report = await runDailySweep(NOW)
    expect(second.status).toBe('VERIFIED')
    expect(report.errors).toBe(1)
    expect(JSON.stringify((console.error as any).mock.calls)).not.toContain('a@b.c')
  })

  test('erreur sur une demande: les suivantes sont traitées', async () => {
    reg({ gmbNextAttemptAt: daysAgo(0) })
    const second = reg({ gmbNextAttemptAt: daysAgo(0) })
    h.provisionRegistration.mockRejectedValueOnce(new Error('x'))
    const report = await runDailySweep(NOW)
    expect(h.provisionRegistration).toHaveBeenLastCalledWith(second.publicId, expect.anything())
    expect(report.errors).toBe(1)
  })

  test('deux passages à 24 h d intervalle: la relance planifiée à +24 h en cours de passage est reprise', async () => {
    const r: Record<string, any> = reg({ gmbNextAttemptAt: daysAgo(0), gmbLastError: 'GmbApiError 503' })
    h.provisionRegistration.mockImplementation(async () => {
      // provision.ts : gmbNextAttemptAt = Date.now() + 24 h, pris 40 s après le début du passage
      r.gmbNextAttemptAt = new Date(NOW.getTime() + 40_000 + 24 * 3600_000)
    })
    await runDailySweep(NOW)
    expect(h.provisionRegistration).toHaveBeenCalledTimes(1)
    const second = new Date(NOW.getTime() + 24 * 3600_000 + 5_000)
    await runDailySweep(second)
    expect(h.provisionRegistration).toHaveBeenCalledTimes(2)
  })

  test('les étapes rapides passent avant les relances', async () => {
    reg({ status: 'PENDING_CONFIRMATION', createdAt: daysAgo(31), confirmedAt: null })
    reg({ status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'l/1', gmbCreatedAt: daysAgo(3) })
    reg({ gmbNextAttemptAt: daysAgo(0) })
    const order: string[] = []
    h.deleteR2Keys.mockImplementation(async () => { order.push('purge') })
    h.finalizeIfVerified.mockImplementation(async () => { order.push('verify'); return false })
    h.provisionRegistration.mockImplementation(async () => { order.push('retry') })
    await runDailySweep(NOW)
    expect(order.indexOf('retry')).toBe(order.length - 1)
    expect(order).toContain('purge')
    expect(order).toContain('verify')
  })

  test('budget de temps dépassé: plus de nouvelle relance, purge et vérifications déjà faites', async () => {
    reg({ status: 'PENDING_CONFIRMATION', createdAt: daysAgo(31), confirmedAt: null })
    reg({ status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'l/1', gmbCreatedAt: daysAgo(3) })
    const a = reg({ gmbNextAttemptAt: daysAgo(0) })
    reg({ gmbNextAttemptAt: daysAgo(0) })
    let t = 0
    h.provisionRegistration.mockImplementation(async () => { t += 241_000 })
    const report = await runDailySweep(NOW, { clock: () => t })
    expect(h.provisionRegistration).toHaveBeenCalledTimes(1)
    expect(h.provisionRegistration).toHaveBeenCalledWith(a.publicId, expect.anything())
    expect(report.retried).toBe(1)
    expect(report.purged).toBe(1)
    expect(h.finalizeIfVerified).toHaveBeenCalledTimes(1)
  })

  test('alerte qui échoue: le traitement continue', async () => {
    reg({ confirmedAt: daysAgo(9), gmbLastError: 'e', gmbAttemptCount: 7, gmbNextAttemptAt: daysAgo(0) })
    const second = reg({ gmbNextAttemptAt: daysAgo(0) })
    h.alertTeam.mockRejectedValue(new Error('brevo'))
    await runDailySweep(NOW)
    expect(h.provisionRegistration).toHaveBeenCalledWith(second.publicId, expect.anything())
  })
})

describe('correctifs de la revue finale', () => {
  const inProgress = (o: Record<string, any> = {}) =>
    reg({ status: 'VERIFICATION_IN_PROGRESS', gmbLocationName: 'l/' + nextId, gmbCreatedAt: daysAgo(3), ...o })

  test('finalizeIfVerified lève une erreur non réessayable (404): NEEDS_REVIEW GOOGLE_REJECTED, une seule alerte', async () => {
    const r = inProgress()
    h.finalizeIfVerified.mockRejectedValue(new GmbApiError('gone', 404, 'not found', false))
    const report = await runDailySweep(NOW)
    expect(r.status).toBe('NEEDS_REVIEW')
    expect(r.reviewReason).toBe('GOOGLE_REJECTED')
    expect(h.alertTeam).toHaveBeenCalledTimes(1)
    expect(h.alertTeam.mock.calls[0][0]).toBe('GOOGLE_REJECTED')
    expect(report.escalated).toBe(1)
    await runDailySweep(NOW)
    expect(h.alertTeam).toHaveBeenCalledTimes(1)
  })

  test('finalizeIfVerified lève toujours (erreur réessayable) et 60 jours dépassés: NEVER_VERIFIED quand même', async () => {
    const r = inProgress({ gmbCreatedAt: daysAgo(61) })
    h.finalizeIfVerified.mockRejectedValue(new GmbApiError('x', 503, '', true))
    const report = await runDailySweep(NOW)
    expect(r.status).toBe('NEEDS_REVIEW')
    expect(r.reviewReason).toBe('NEVER_VERIFIED')
    expect(report.neverVerified).toBe(1)
    expect(h.alertTeam.mock.calls.map((c) => c[0])).toEqual(['NEVER_VERIFIED'])
  })

  test('finalizeIfVerified lève (erreur quelconque) avant 60 jours: reste en cours, erreur comptée', async () => {
    const r = inProgress()
    h.finalizeIfVerified.mockRejectedValue(new Error('x'))
    const report = await runDailySweep(NOW)
    expect(r.status).toBe('VERIFICATION_IN_PROGRESS')
    expect(report.errors).toBe(1)
  })

  test('échec OAuth: aucune demande déplacée, une seule alerte GOOGLE_AUTH par passage', async () => {
    const a = inProgress()
    const b = inProgress()
    h.finalizeIfVerified.mockRejectedValue(new GmbApiError('auth', 401, '', false, true))
    const report = await runDailySweep(NOW)
    expect(a.status).toBe('VERIFICATION_IN_PROGRESS')
    expect(b.status).toBe('VERIFICATION_IN_PROGRESS')
    expect(h.alertTeam.mock.calls.filter((c) => c[0] === 'GOOGLE_AUTH')).toHaveLength(1)
    expect(h.alertTeam.mock.calls.filter((c) => c[0] === 'GOOGLE_REJECTED')).toHaveLength(0)
    expect(report.authAlert).toBe(true)
  })

  test('échec OAuth signalé par provisionRegistration: une seule alerte pour toutes les relances', async () => {
    reg({ gmbNextAttemptAt: daysAgo(0) })
    reg({ gmbNextAttemptAt: daysAgo(0) })
    h.provisionRegistration.mockImplementation(async (_id: string, opts: any) => {
      await opts.onAuthFailure(h.rows[0])
      await opts.onAuthFailure(h.rows[1])
    })
    const report = await runDailySweep(NOW)
    expect(h.alertTeam.mock.calls.filter((c) => c[0] === 'GOOGLE_AUTH')).toHaveLength(1)
    expect(report.authAlert).toBe(true)
    expect(h.rows.every((r) => r.status === 'CONFIRMED')).toBe(true)
  })

  test('relance d\'une ancienne demande: un seul échec ne l\'escalade pas', async () => {
    const r = reg({ confirmedAt: daysAgo(40), gmbLastError: 'GmbApiError 503', gmbAttemptCount: 1, gmbNextAttemptAt: daysAgo(0) })
    const report = await runDailySweep(NOW)
    expect(r.status).toBe('CONFIRMED')
    expect(report.escalated).toBe(0)
    expect(h.provisionRegistration).toHaveBeenCalledTimes(1)
  })

  test('6 échecs: pas encore d\'escalade', async () => {
    const r = reg({ gmbLastError: 'e', gmbAttemptCount: 6, gmbNextAttemptAt: daysAgo(0) })
    await runDailySweep(NOW)
    expect(r.status).toBe('CONFIRMED')
  })

  test('NEVER_VERIFIED: verificationExpiresAt dans le futur prime sur un gmbCreatedAt ancien (après relance)', async () => {
    const r = inProgress({ gmbCreatedAt: daysAgo(100), verificationExpiresAt: new Date(NOW.getTime() + 30 * 24 * 3600_000) })
    await runDailySweep(NOW)
    expect(r.status).toBe('VERIFICATION_IN_PROGRESS')
  })

  test('NEVER_VERIFIED: verificationExpiresAt échu: escalade', async () => {
    const r = inProgress({ gmbCreatedAt: daysAgo(10), verificationExpiresAt: new Date(NOW.getTime() - 1000) })
    await runDailySweep(NOW)
    expect(r.reviewReason).toBe('NEVER_VERIFIED')
  })

  test('purge: lien de confirmation encore valide (nouvelle soumission): conservé', async () => {
    reg({ status: 'PENDING_CONFIRMATION', createdAt: daysAgo(40), confirmedAt: null, confirmationExpiresAt: new Date(NOW.getTime() + 3 * 24 * 3600_000) })
    const report = await runDailySweep(NOW)
    expect(h.rows).toHaveLength(1)
    expect(h.deleteR2Keys).not.toHaveBeenCalled()
    expect(report.purged).toBe(0)
  })

  test('purge: lien expiré: supprimé', async () => {
    reg({ status: 'PENDING_CONFIRMATION', createdAt: daysAgo(40), confirmedAt: null, confirmationExpiresAt: daysAgo(10) })
    await runDailySweep(NOW)
    expect(h.rows).toHaveLength(0)
  })
})

describe('rappel de vérification par SMS', () => {
  const DAY = 24 * 3600_000
  // verificationExpiresAt = entrée en AWAITING_VERIFICATION + 60 jours
  const awaiting = (daysSinceEntry: number, o: Record<string, any> = {}): Record<string, any> =>
    reg({
      status: 'AWAITING_VERIFICATION', verificationTokenHash: 'old-hash', verificationAttempts: 0,
      verificationExpiresAt: new Date(NOW.getTime() + (60 - daysSinceEntry) * DAY), reminderSentAt: null, gmbVerificationName: null,
      gmbLocationName: 'locations/1', ...o,
    })

  test('3 jours sans SMS demandé : un rappel, nouveau jeton (hash remplacé), reminderSentAt posé', async () => {
    const r = awaiting(3)
    const report = await runDailySweep(NOW)
    expect(h.sendVerificationRequestEmail).toHaveBeenCalledTimes(1)
    const [sentReg, token] = h.sendVerificationRequestEmail.mock.calls[0]
    expect(sentReg.id).toBe(r.id)
    expect(r.verificationTokenHash).toBe(createHash('sha256').update(token).digest('hex'))
    expect(r.verificationTokenHash).not.toBe('old-hash')
    expect(r.reminderSentAt).toEqual(NOW)
    expect(r.status).toBe('AWAITING_VERIFICATION')
    expect(report.reminded).toBe(1)
  })

  test('un seul rappel : le passage suivant ne renvoie rien', async () => {
    awaiting(5)
    await runDailySweep(NOW)
    await runDailySweep(new Date(NOW.getTime() + DAY))
    expect(h.sendVerificationRequestEmail).toHaveBeenCalledTimes(1)
  })

  test('moins de 3 jours, SMS déjà lancé ou rappel déjà envoyé : aucun rappel', async () => {
    awaiting(2)
    awaiting(10, { gmbVerificationName: 'locations/1/verifications/2' })
    awaiting(10, { reminderSentAt: daysAgo(1) })
    const report = await runDailySweep(NOW)
    expect(h.sendVerificationRequestEmail).not.toHaveBeenCalled()
    expect(report.reminded).toBe(0)
  })

  test('échec de l’e-mail : ancien jeton rétabli, rappel retenté au passage suivant', async () => {
    const r = awaiting(4)
    h.sendVerificationRequestEmail.mockRejectedValueOnce(new Error('brevo'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const report = await runDailySweep(NOW)
    expect(r.verificationTokenHash).toBe('old-hash')
    expect(r.reminderSentAt).toBeNull()
    expect(report.reminded).toBe(0)
    expect(report.errors).toBe(1)
    await runDailySweep(NOW)
    spy.mockRestore()
    expect(h.sendVerificationRequestEmail).toHaveBeenCalledTimes(2)
    expect(r.reminderSentAt).toEqual(NOW)
  })

  test('jamais lancé depuis 60 jours : escalade NEVER_VERIFIED, pas de rappel', async () => {
    const r = awaiting(61)
    await runDailySweep(NOW)
    expect(r.status).toBe('NEEDS_REVIEW')
    expect(r.reviewReason).toBe('NEVER_VERIFIED')
    expect(h.sendVerificationRequestEmail).not.toHaveBeenCalled()
  })
})

describe('AUTO apparue après coup (SMS jamais demandé)', () => {
  const waiting = (o: Record<string, any> = {}): Record<string, any> =>
    reg({
      status: 'AWAITING_VERIFICATION', verificationTokenHash: 'h', verificationAttempts: 0, gmbVerificationName: null,
      gmbLocationName: 'locations/1', verificationExpiresAt: new Date(NOW.getTime() + 59 * 24 * 3600_000), reminderSentAt: null, ...o,
    })

  test('AUTO proposée : lancée, VERIFICATION_IN_PROGRESS, comptée dans autoStarted', async () => {
    const r = waiting()
    h.fetchVerificationOptions.mockResolvedValue([{ verificationMethod: 'AUTO' }, { verificationMethod: 'OFFLINE_VIDEO' }])
    const report = await runDailySweep(NOW)
    expect(h.fetchVerificationOptions).toHaveBeenCalledWith('locations/1', 'fr')
    expect(h.startAutoVerification).toHaveBeenCalledTimes(1)
    expect(r.status).toBe('VERIFICATION_IN_PROGRESS')
    expect(report.autoStarted).toBe(1)
  })

  test('AUTO toujours absente : rien ne change', async () => {
    const r = waiting()
    h.fetchVerificationOptions.mockResolvedValue([{ verificationMethod: 'SMS', phoneNumber: '+33600000000' }])
    const report = await runDailySweep(NOW)
    expect(h.startAutoVerification).not.toHaveBeenCalled()
    expect(r.status).toBe('AWAITING_VERIFICATION')
    expect(report.autoStarted).toBe(0)
  })

  test('SMS déjà demandé : Google non interrogé', async () => {
    waiting({ gmbVerificationName: 'locations/1/verifications/2' })
    await runDailySweep(NOW)
    expect(h.fetchVerificationOptions).not.toHaveBeenCalled()
  })

  test('erreur Google sur une demande : les autres sont traitées, erreur comptée', async () => {
    const first = waiting()
    const second = waiting({ gmbLocationName: 'locations/2' })
    h.fetchVerificationOptions.mockImplementation(async (name: string) => {
      if (name === 'locations/1') throw new GmbApiError('boom', 503, '')
      return [{ verificationMethod: 'AUTO' }]
    })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const report = await runDailySweep(NOW)
    spy.mockRestore()
    expect(first.status).toBe('AWAITING_VERIFICATION')
    expect(second.status).toBe('VERIFICATION_IN_PROGRESS')
    expect(report.errors).toBe(1)
    expect(report.autoStarted).toBe(1)
  })

  test('jeton OAuth refusé : une seule alerte GOOGLE_AUTH, lot interrompu', async () => {
    waiting()
    waiting({ gmbLocationName: 'locations/2' })
    h.fetchVerificationOptions.mockRejectedValue(new GmbApiError('auth', 401, '', false, true))
    const report = await runDailySweep(NOW)
    expect(h.fetchVerificationOptions).toHaveBeenCalledTimes(1)
    expect(h.alertTeam.mock.calls.filter((c) => c[0] === 'GOOGLE_AUTH')).toHaveLength(1)
    expect(report.authAlert).toBe(true)
  })
})
