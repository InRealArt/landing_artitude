import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const { rows, prismaMock, uploaded, uploadToR2, deleteR2Prefix, r2PrefixExists, sendConfirmationEmail, verifyTurnstile } = vi.hoisted(() => {
  const rows: Array<Record<string, any>> = []
  const prismaMock = {
    artitudeRegistration: {
      findMany: vi.fn(async ({ where }: any) => rows.filter((r) => r.contactEmail === where.contactEmail).reverse()),
      findFirst: vi.fn(async ({ where }: any) =>
        [...rows].reverse().find((r) => r.contactEmail === where.contactEmail && (!where.status || r.status === where.status)) ?? null),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: rows.length + 1, createdAt: new Date(), confirmationSentAt: null, ...data }
        rows.push(row)
        return row
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = rows.find((r) => r.id === where.id)!
        Object.assign(row, data)
        return row
      }),
    },
    artist: { create: vi.fn() },
    artitudeArtist: { create: vi.fn() },
  }
  const uploaded: string[] = []
  const uploadToR2 = vi.fn(async ({ key }: { key: string }) => {
    uploaded.push(key)
    return `https://r2.test/${key}`
  })
  return {
    rows, prismaMock, uploaded, uploadToR2,
    deleteR2Prefix: vi.fn(async (..._a: unknown[]) => {}),
    r2PrefixExists: vi.fn(async (..._a: unknown[]) => false),
    sendConfirmationEmail: vi.fn(async (..._args: unknown[]) => {}),
    verifyTurnstile: vi.fn(async (..._args: unknown[]) => true),
  }
})
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/r2-client', () => ({ uploadToR2, deleteR2Prefix, r2PrefixExists }))
vi.mock('sharp', () => ({ default: () => ({ webp: () => ({ toBuffer: async () => Buffer.from('webp') }) }) }))
vi.mock('@/lib/registration/notify', () => ({ sendConfirmationEmail }))
vi.mock('@/lib/turnstile', () => ({ verifyTurnstile }))

import { parseRegistration, validatePhotos } from '@/lib/registration/parse'
import { resendConfirmation, submitRegistration } from '@/lib/registration/submit'
import { POST as register } from '@/app/api/artitude/register/route'
import { POST as resend } from '@/app/api/artitude/resend-confirmation/route'

const NOW = new Date('2026-12-10T10:00:00Z')
const jpeg = (name = 'p.jpg') => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])], name, { type: 'image/jpeg' })

function form(over: Record<string, string | null> = {}, withPhotos = true): FormData {
  const base: Record<string, string> = {
    firstName: 'Ada', lastName: 'Lovelace', email: 'Ada@Example.com', language: 'fr', discipline: 'Peinture',
    title: 'Atelier Ada', phone: '+33102030405', addressLine: '1 rue X', postalCode: '75001', locality: 'Paris',
    regionCode: 'FR', description: 'Une description', publicAccess: 'HOURS',
    hours: JSON.stringify([{ day: 'MONDAY', open: true, openTime: '09:00', closeTime: '18:00' }]),
    termsAccepted: 'true', newsletterConsent: 'true', turnstileToken: 'ts-token',
  }
  const fd = new FormData()
  for (const [k, v] of Object.entries({ ...base, ...over })) if (v !== null) fd.set(k, v)
  if (withPhotos) {
    fd.set('photoCover', jpeg()); fd.set('photoInterior1', jpeg()); fd.set('photoOwner', jpeg())
    fd.set('photoArtwork1', jpeg())
  }
  return fd
}

function parsed(over: Record<string, string | null> = {}) {
  const r = parseRegistration(form(over))
  if (!r.ok) throw new Error(r.error)
  return r
}

const req = (url: string, init: RequestInit) => new Request(`https://site.test${url}`, init) as any

beforeEach(() => {
  rows.length = 0
  uploaded.length = 0
  vi.clearAllMocks()
  r2PrefixExists.mockResolvedValue(false)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'true')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })))
  verifyTurnstile.mockResolvedValue(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('parseRegistration', () => {
  test('champs obligatoires', () => {
    for (const f of ['email', 'discipline', 'publicAccess', 'termsAccepted'])
      expect(parseRegistration(form({ [f]: null })).ok).toBe(false)
    expect(parseRegistration(form({ email: 'pasunmail' })).ok).toBe(false)
  })
  test('description facultative', () => {
    expect(parseRegistration(form({ description: null })).ok).toBe(true)
  })
  test('publicAccess inconnu refusé', () => {
    expect(parseRegistration(form({ publicAccess: 'MAYBE' })).ok).toBe(false)
  })
  test('newsletter facultative', () => {
    const r = parseRegistration(form({ newsletterConsent: null }))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data.newsletterConsent).toBe(false)
  })
  test('conditions non acceptées refusées, e-mail normalisé', () => {
    expect(parseRegistration(form({ termsAccepted: 'false' })).ok).toBe(false)
    expect(parsed().data.email).toBe('ada@example.com')
  })
  test('photos obligatoires et URL du site validée', () => {
    expect(parseRegistration(form({}, false)).ok).toBe(false)
    expect(parseRegistration(form({ websiteUri: 'javascript:alert(1)' })).ok).toBe(false)
  })
  test('validatePhotos: taille, signature et type, messages inchangés', async () => {
    const big = new File([new Uint8Array(1024 * 1024 + 1)], 'b.jpg', { type: 'image/jpeg' })
    expect(await validatePhotos([{ label: 'Propriétaire', file: big }])).toMatch(/^Photo "Propriétaire" dépasse 1 Mo/)
    const gif = new File([new Uint8Array([0x47, 0x49, 0x46, 0x38])], 'g.gif', { type: 'image/gif' })
    expect(await validatePhotos([{ label: 'X', file: gif }])).toBe('Photo "X" : seuls JPEG, PNG et WebP sont acceptés')
    const lie = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'l.jpg', { type: 'image/gif' })
    expect(await validatePhotos([{ label: 'X', file: lie }])).toBe('Photo "X" : type de fichier non autorisé')
    expect(await validatePhotos([{ label: 'X', file: jpeg() }])).toBeNull()
  })
})

describe('submitRegistration', () => {
  test('crée la demande, photos sous ARTITUDE/<Prénom Nom>/, jeton haché, expire à 7 jours', async () => {
    const p = parsed()
    const { publicId } = await submitRegistration(p.data, p.photos)
    expect(uploaded.length).toBeGreaterThan(0)
    expect(uploaded.every((k) => k.startsWith('ARTITUDE/Ada Lovelace/') || k === 'artists/Ada Lovelace/Ada Lovelace.webp')).toBe(true)
    const created = rows[0]
    expect(created.status).toBe('PENDING_CONFIRMATION')
    expect(created.publicId).toBe(publicId)
    const sentToken = sendConfirmationEmail.mock.calls[0][1] as string
    expect(created.confirmationTokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(created.confirmationTokenHash).not.toBe(sentToken)
    expect(created.confirmationExpiresAt).toEqual(new Date(NOW.getTime() + 7 * 86400000))
    expect(created.confirmationSentAt).toEqual(NOW)
    expect(created.termsAcceptedAt).toEqual(NOW)
    expect(created.newsletterConsentAt).toEqual(NOW)
    expect(created.photoUrls.cover).toContain('ARTITUDE/Ada Lovelace/cover/main.jpg')
    expect(created.photoUrls.r2Folder).toBe('Ada Lovelace')
    expect(created.artistImageUrl).toBe('https://r2.test/artists/Ada Lovelace/Ada Lovelace.webp')
  })


  test('disposition R2 historique: nom en casse titre, accents conservés', async () => {
    const p = parsed({ firstName: 'jean-pierre', lastName: 'éMILE dupont' })
    await submitRegistration(p.data, p.photos)
    expect(uploaded).toContain('ARTITUDE/Jean-pierre Émile Dupont/cover/main.jpg')
    expect(uploaded).toContain('ARTITUDE/Jean-pierre Émile Dupont/owner/main.jpg')
    expect(uploaded).toContain('ARTITUDE/Jean-pierre Émile Dupont/interior/1.jpg')
    expect(uploaded).toContain('ARTITUDE/Jean-pierre Émile Dupont/artworks/1.jpg')
    expect(uploaded).toContain('artists/Jean-pierre Émile Dupont/Jean-pierre Émile Dupont.webp')
    expect(rows[0].photoUrls.r2Folder).toBe('Jean-pierre Émile Dupont')
    expect(r2PrefixExists).toHaveBeenCalledWith('ARTITUDE/Jean-pierre Émile Dupont/')
    expect(r2PrefixExists).toHaveBeenCalledWith('artists/Jean-pierre Émile Dupont/')
  })

  test('dossier déjà occupé: suffixe des 4 premiers caractères du publicId, jamais d écrasement', async () => {
    r2PrefixExists.mockImplementation(async (p: unknown) => p === 'ARTITUDE/Ada Lovelace/')
    const p = parsed()
    const { publicId } = await submitRegistration(p.data, p.photos)
    const folder = `Ada Lovelace (${publicId.slice(0, 4)})`
    expect(uploaded.every((k) => k.startsWith(`ARTITUDE/${folder}/`) || k === `artists/${folder}/${folder}.webp`)).toBe(true)
    expect(uploaded.some((k) => k.startsWith('ARTITUDE/Ada Lovelace/'))).toBe(false)
    expect(rows[0].photoUrls.r2Folder).toBe(folder)
  })

  test('double collision: 8 premiers caractères', async () => {
    r2PrefixExists.mockImplementation(async (p: unknown) => !/\([0-9a-f]{8}\)\/$/.test(p as string))
    const p = parsed()
    const { publicId } = await submitRegistration(p.data, p.photos)
    expect(rows[0].photoUrls.r2Folder).toBe(`Ada Lovelace (${publicId.slice(0, 8)})`)
  })

  test('nom sans caractère exploitable: dossier = publicId', async () => {
    const p = parsed({ firstName: '///', lastName: '\\\\' })
    const { publicId } = await submitRegistration(p.data, p.photos)
    expect(rows[0].photoUrls.r2Folder).toBe(publicId)
    expect(uploaded).toContain(`artists/${publicId}/${publicId}.webp`)
  })

  test('échec R2: nettoyage du dossier choisi (suffixé), jamais du dossier préexistant', async () => {
    r2PrefixExists.mockImplementation(async (p: unknown) => p === 'artists/Ada Lovelace/')
    uploadToR2.mockRejectedValueOnce(new Error('r2 down'))
    const p = parsed()
    await expect(submitRegistration(p.data, p.photos)).rejects.toThrow()
    const deleted = deleteR2Prefix.mock.calls.map((c) => c[0] as string)
    expect(deleted).toHaveLength(2)
    expect(deleted.every((d) => /^(ARTITUDE|artists)\/Ada Lovelace \([0-9a-f]{4}\)\/$/.test(d))).toBe(true)
  })

  test('échec de la vérification R2: aucune écriture, aucune ligne, aucun nettoyage', async () => {
    r2PrefixExists.mockRejectedValueOnce(new Error('r2 list down'))
    const p = parsed()
    await expect(submitRegistration(p.data, p.photos)).rejects.toThrow()
    expect(uploadToR2).not.toHaveBeenCalled()
    expect(deleteR2Prefix).not.toHaveBeenCalled()
    expect(rows).toHaveLength(0)
  })

  test('même e-mail en attente: nouveau lien, données et photos inchangées', async () => {
    const p = parsed()
    await submitRegistration(p.data, p.photos)
    const firstHash = rows[0].confirmationTokenHash
    const firstUploads = uploaded.length
    const other = parsed({ title: 'Autre nom' })
    await submitRegistration(other.data, other.photos)
    expect(rows).toHaveLength(1)
    expect(rows[0].businessName).toBe('Atelier Ada')
    expect(rows[0].confirmationTokenHash).not.toBe(firstHash)
    expect(uploaded).toHaveLength(firstUploads)
    expect(sendConfirmationEmail).toHaveBeenCalledTimes(2)
  })

  test('même e-mail déjà confirmé: aucun e-mail, aucun envoi R2, succès générique', async () => {
    rows.push({ id: 1, publicId: 'old', contactEmail: 'ada@example.com', status: 'CONFIRMED', createdAt: new Date() })
    const p = parsed()
    await expect(submitRegistration(p.data, p.photos)).resolves.toBeDefined()
    expect(sendConfirmationEmail).not.toHaveBeenCalled()
    expect(uploadToR2).not.toHaveBeenCalled()
    expect(rows).toHaveLength(1)
  })

  test('aucune ligne Artist ni ArtitudeArtist créée', async () => {
    const p = parsed()
    await submitRegistration(p.data, p.photos)
    expect(prismaMock.artist.create).not.toHaveBeenCalled()
    expect(prismaMock.artitudeArtist.create).not.toHaveBeenCalled()
  })

  test('échec d’envoi R2: photos nettoyées, aucune ligne', async () => {
    uploadToR2.mockRejectedValueOnce(new Error('r2 down'))
    const p = parsed()
    await expect(submitRegistration(p.data, p.photos)).rejects.toThrow()
    expect(rows).toHaveLength(0)
    expect(deleteR2Prefix).toHaveBeenCalled()
  })

  test('échec e-mail: ligne et photos conservées, EMAIL_FAILED, renvoi possible sans nouvelles photos', async () => {
    sendConfirmationEmail.mockRejectedValueOnce(new Error('brevo down'))
    const p = parsed()
    await expect(submitRegistration(p.data, p.photos)).rejects.toMatchObject({ code: 'EMAIL_FAILED' })
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('PENDING_CONFIRMATION')
    expect(rows[0].confirmationSentAt).toBeNull()
    expect(deleteR2Prefix).not.toHaveBeenCalled()
    const uploads = uploaded.length
    await submitRegistration(p.data, p.photos)
    expect(rows).toHaveLength(1)
    expect(uploaded).toHaveLength(uploads)
    expect(rows[0].confirmationSentAt).toEqual(NOW)
  })
})

describe('resendConfirmation', () => {
  const pending = (over = {}) => ({
    id: 1, publicId: 'p', contactEmail: 'ada@example.com', status: 'PENDING_CONFIRMATION', language: 'fr',
    confirmationSentAt: new Date(NOW.getTime() - 11 * 60000), createdAt: new Date(), ...over,
  })
  test('même réponse pour une adresse inconnue', async () => {
    await expect(resendConfirmation('inconnu@example.com')).resolves.toBeUndefined()
    expect(sendConfirmationEmail).not.toHaveBeenCalled()
  })
  test('envoie un nouveau lien après 10 minutes', async () => {
    rows.push(pending())
    await resendConfirmation('ADA@example.com')
    expect(sendConfirmationEmail).toHaveBeenCalledTimes(1)
    expect(rows[0].confirmationExpiresAt).toEqual(new Date(NOW.getTime() + 7 * 86400000))
  })
  test('pas de nouvel envoi avant 10 minutes', async () => {
    rows.push(pending({ confirmationSentAt: new Date(NOW.getTime() - 5 * 60000) }))
    await resendConfirmation('ada@example.com')
    expect(sendConfirmationEmail).not.toHaveBeenCalled()
  })
  test('échec e-mail avalé', async () => {
    rows.push(pending())
    sendConfirmationEmail.mockRejectedValueOnce(new Error('down'))
    await expect(resendConfirmation('ada@example.com')).resolves.toBeUndefined()
  })
  test('demande déjà confirmée: aucun e-mail', async () => {
    rows.push(pending({ status: 'CONFIRMED' }))
    await resendConfirmation('ada@example.com')
    expect(sendConfirmationEmail).not.toHaveBeenCalled()
  })
})

describe('routes', () => {
  const post = (fd: FormData) => register(req('/api/artitude/register', { method: 'POST', body: fd, headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } }))

  test('register: drapeau off → 404', async () => {
    vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'false')
    expect((await post(form())).status).toBe(404)
    expect(verifyTurnstile).not.toHaveBeenCalled()
  })
  test('register: Turnstile refusé → 403 TURNSTILE_FAILED, sans envoi R2 ni écriture', async () => {
    verifyTurnstile.mockResolvedValue(false)
    const res = await post(form())
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'TURNSTILE_FAILED' })
    expect(uploadToR2).not.toHaveBeenCalled()
    expect(prismaMock.artitudeRegistration.create).not.toHaveBeenCalled()
  })
  test('register: succès, IP de x-forwarded-for transmise, réponse sans identifiant', async () => {
    const res = await post(form())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true })
    expect(verifyTurnstile).toHaveBeenCalledWith('ts-token', '1.2.3.4')
  })
  test('register: données invalides → 400 sans Turnstile consommé', async () => {
    const res = await post(form({ email: 'x' }))
    expect(res.status).toBe(400)
    expect(verifyTurnstile).not.toHaveBeenCalled()
  })
  test('register: photo invalide → 400', async () => {
    const fd = form()
    fd.set('photoCover', new File([new Uint8Array([1, 2, 3, 4])], 'x.jpg', { type: 'image/jpeg' }))
    expect((await post(fd)).status).toBe(400)
  })
  test('register: échec e-mail → 502 EMAIL_FAILED, ligne conservée', async () => {
    sendConfirmationEmail.mockRejectedValueOnce(new Error('brevo down'))
    const res = await post(form())
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'EMAIL_FAILED' })
    expect(rows).toHaveLength(1)
  })
  test('register: NEXT_PUBLIC_SITE_URL absente (le helper lève) → 502 EMAIL_FAILED', async () => {
    sendConfirmationEmail.mockRejectedValueOnce(new Error('NEXT_PUBLIC_SITE_URL not configured'))
    expect((await post(form())).status).toBe(502)
  })

  const postResend = (body: unknown) =>
    resend(req('/api/artitude/resend-confirmation', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }))
  test('resend: drapeau off → 404', async () => {
    vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'false')
    expect((await postResend({ email: 'a@b.fr' })).status).toBe(404)
  })
  test('resend: toujours { success: true }, même pour un corps invalide ou inconnu', async () => {
    for (const body of [{ email: 'inconnu@example.com' }, { email: 42 }, 'pas du json']) {
      const res = await postResend(body)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true })
    }
  })
})

describe('journaux sans adresse e-mail', () => {
  const logged = () => JSON.stringify((console.error as any).mock.calls)
  const LEAK = new Error('failure for ada@example.com token=abc')

  test('échec e-mail à la soumission', async () => {
    sendConfirmationEmail.mockRejectedValueOnce(LEAK)
    const p = parsed()
    await expect(submitRegistration(p.data, p.photos)).rejects.toMatchObject({ code: 'EMAIL_FAILED' })
    expect((console.error as any).mock.calls.length).toBeGreaterThan(0)
    expect(logged()).not.toMatch(/ada@example\.com|token=abc/)
  })

  test('échec du nettoyage R2', async () => {
    uploadToR2.mockRejectedValueOnce(new Error('r2 ada@example.com'))
    deleteR2Prefix.mockRejectedValue(LEAK)
    const p = parsed()
    await expect(submitRegistration(p.data, p.photos)).rejects.toThrow()
    expect(logged()).toContain('R2 cleanup failed')
    expect(logged()).not.toMatch(/ada@example\.com|token=abc/)
  })

  test('échec du renvoi', async () => {
    rows.push({
      id: 1, publicId: 'p', contactEmail: 'ada@example.com', status: 'PENDING_CONFIRMATION', language: 'fr',
      confirmationSentAt: new Date(NOW.getTime() - 11 * 60000), createdAt: new Date(),
    })
    sendConfirmationEmail.mockRejectedValueOnce(LEAK)
    await resendConfirmation('ada@example.com')
    expect(logged()).toContain('failed')
    expect(logged()).not.toMatch(/ada@example\.com|token=abc/)
  })

  test('exception de la route register', async () => {
    verifyTurnstile.mockRejectedValueOnce(LEAK)
    const res = await register(req('/api/artitude/register', { method: 'POST', body: form() }))
    expect(res.status).toBe(500)
    expect(logged()).not.toMatch(/ada@example\.com|token=abc/)
  })
})
