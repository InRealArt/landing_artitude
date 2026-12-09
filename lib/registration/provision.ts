import { prisma } from '@/lib/prisma'
import {
  GmbApiError,
  addMedia,
  createLocation,
  fetchVerificationOptions,
  getLocationMetadata,
  hasVoiceOfMerchant,
  searchGoogleLocations,
  verifyLocation,
} from '@/lib/gmb/api'
import { isGoogleDuplicate } from '@/lib/gmb/duplicates'
import { buildLocationPayload, buildMediaItems, type PhotoUrls, type PublicAccess } from '@/lib/gmb/location-payload'
import { DAILY_CREATION_CAP, NEVER_VERIFIED_AFTER_DAYS } from './config'
import { alertTeam, sendPendingReviewEmail, sendVerificationRequestEmail, sendVerifiedEmail, type AlertKind } from './notify'
import { canTransition, type Status } from './status'
import { createToken } from './tokens'

const LOCK_MS = 5 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const RETRY_DELAYS_MS = [1000, 4000]

type Reg = NonNullable<Awaited<ReturnType<typeof prisma.artitudeRegistration.findUnique>>>
type Sleep = (ms: number) => Promise<void>
type Options = {
  sleep?: Sleep
  /** Appelé (au plus une alerte par passage côté sweep) quand le jeton OAuth Google est refusé. Absent : alerte directe. */
  onAuthFailure?: (reg: Reg) => Promise<void>
}

const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Journal sans donnée personnelle : seul le nom de l'erreur est consigné. */
export function logFailure(what: string, err: unknown): void {
  console.error(`[registration] ${what} failed:`, err instanceof Error ? err.name : 'unknown error')
}

async function safely(what: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn()
  } catch (err) {
    logFailure(what, err)
  }
}

const tomorrow = () => new Date(Date.now() + DAY_MS)

/** Jusqu'à 3 essais (délais 1 s puis 4 s) pour les erreurs Google réessayables. */
async function withRetry<T>(fn: () => Promise<T>, sleep: Sleep): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      const retryable = err instanceof GmbApiError && err.retryable
      if (!retryable || attempt >= RETRY_DELAYS_MS.length) throw err
      await sleep(RETRY_DELAYS_MS[attempt])
    }
  }
}

/** Change le statut en vérifiant la table de transitions et le statut courant (atomique). Renvoie false si perdu. */
export async function setStatus(reg: Reg, to: Status, data: Record<string, unknown> = {}): Promise<boolean> {
  const from = reg.status as Status
  if (!canTransition(from, to)) throw new Error(`invalid transition ${from} -> ${to}`)
  const res = await prisma.artitudeRegistration.updateMany({ where: { id: reg.id, status: from }, data: { status: to, ...data } })
  if (res.count === 0) return false
  reg.status = to
  return true
}

async function toReview(reg: Reg, reason: AlertKind, detail: string | undefined, lastError?: string): Promise<void> {
  await setStatus(reg, 'NEEDS_REVIEW', { reviewReason: reason, ...(lastError !== undefined ? { gmbLastError: lastError } : {}) })
  await safely('team alert', () => alertTeam(reason, reg, detail))
  await safely('pending review email', () => sendPendingReviewEmail(reg))
}

const isAuthFailure = (err: unknown) => err instanceof GmbApiError && err.auth

/** Jeton OAuth refusé : problème de configuration, pas de la demande. Une alerte équipe, la demande reste réessayable. */
async function reportAuthFailure(reg: Reg, options: Options): Promise<void> {
  if (options.onAuthFailure) {
    await safely('auth failure report', () => options.onAuthFailure!(reg))
    return
  }
  await safely('team alert', () => alertTeam('GOOGLE_AUTH', reg, 'Le jeton OAuth Google est refusé (invalid_grant ?) : renouveler GOOGLE_REFRESH_TOKEN.'))
}

/**
 * Erreur Google ou inattendue : refus définitif vers NEEDS_REVIEW, sinon nouvel essai le lendemain.
 * Un échec OAuth ne déplace jamais la demande (ni compteur d'échecs) : elle redevient éligible dès le jeton corrigé.
 */
async function handleFailure(reg: Reg, err: unknown, options: Options = {}): Promise<void> {
  logFailure('google call', err)
  if (isAuthFailure(err)) {
    await prisma.artitudeRegistration.update({
      where: { id: reg.id },
      data: { gmbNextAttemptAt: tomorrow(), gmbLastError: `GmbApiError ${(err as GmbApiError).status}` },
    })
    await reportAuthFailure(reg, options)
    return
  }
  if (err instanceof GmbApiError && !err.retryable) {
    await toReview(reg, 'GOOGLE_REJECTED', `Google a refusé la demande (HTTP ${err.status}).\n${err.body.slice(0, 500)}`, `GmbApiError ${err.status}`)
    return
  }
  const lastError = err instanceof GmbApiError ? `GmbApiError ${err.status}` : err instanceof Error ? err.name : 'Error'
  await prisma.artitudeRegistration.update({
    where: { id: reg.id },
    data: { gmbAttemptCount: reg.gmbAttemptCount + 1, gmbNextAttemptAt: tomorrow(), gmbLastError: lastError },
  })
}

function photoItems(reg: Reg) {
  return buildMediaItems((reg.photoUrls ?? {}) as PhotoUrls)
    .filter((i) => Boolean(i.sourceUrl))
}

/**
 * Envoie les photos pas encore envoyées. Une photo refusée (erreur non réessayable) est renvoyée dans failed ;
 * une erreur réessayable la laisse simplement en attente. Seules les URLs réellement envoyées sont enregistrées.
 */
export async function uploadPendingPhotos(reg: Reg): Promise<{ failed: string[] }> {
  const failed: string[] = []
  if (!reg.gmbLocationName) return { failed }
  const uploaded = new Set((reg.gmbUploadedPhotos ?? []) as string[])
  for (const item of photoItems(reg)) {
    if (uploaded.has(item.sourceUrl)) continue
    try {
      await addMedia(reg.gmbLocationName, item)
      uploaded.add(item.sourceUrl)
      reg.gmbUploadedPhotos = [...uploaded]
      await prisma.artitudeRegistration.update({ where: { id: reg.id }, data: { gmbUploadedPhotos: [...uploaded] } })
    } catch (err) {
      logFailure('photo upload', err)
      if (isAuthFailure(err)) throw err
      if (err instanceof GmbApiError && !err.retryable) failed.push(item.sourceUrl)
    }
  }
  return { failed }
}

/**
 * Lance la vérification AUTO et passe en VERIFICATION_IN_PROGRESS (atomique sur le statut). Faux si le statut a changé.
 * Les options de Google évoluent (SMS au début, AUTO environ 30 min plus tard) : utilisé aussi depuis la page de
 * vérification et le balayage. retry: false = un seul essai.
 */
export async function startAutoVerification(reg: Reg, options: { sleep?: Sleep; retry?: boolean } = {}): Promise<boolean> {
  const name = reg.gmbLocationName
  if (!name) return false
  const call = () => verifyLocation(name, { method: 'AUTO', languageCode: reg.language })
  const verification = options.retry === false ? await call() : await withRetry(call, options.sleep ?? defaultSleep)
  return setStatus(reg, 'VERIFICATION_IN_PROGRESS', {
    gmbVerificationName: verification.name || null,
    gmbLastError: null,
    gmbNextAttemptAt: null,
    // Délai de 60 jours repris à zéro à chaque entrée (y compris après un retry admin).
    verificationExpiresAt: new Date(Date.now() + NEVER_VERIFIED_AFTER_DAYS * DAY_MS),
  })
}

/**
 * AUTO si Google la propose (publication sans action de l'artiste). Sinon, repli SMS : l'artiste reçoit un lien vers
 * une petite page (jeton à usage de lien, seul le hash est stocké) où Google lui envoie le code. Ni AUTO ni SMS :
 * revue manuelle.
 * Repli SMS : l'e-mail part AVANT la bascule en AWAITING_VERIFICATION. S'il échoue, la demande reste CONFIRMED et suit
 * le traitement habituel des erreurs réessayables (nouvel essai au prochain passage, avec un nouveau jeton) : aucun
 * état AWAITING sans lien envoyé, donc aucun jeton perdu.
 */
export async function prepareVerification(reg: Reg, options: Options = {}): Promise<void> {
  const sleep = options.sleep ?? defaultSleep
  const name = reg.gmbLocationName
  if (!name) return
  try {
    const methods = await withRetry(() => fetchVerificationOptions(name, reg.language), sleep)
    if (!methods.some((m) => m.verificationMethod === 'AUTO')) {
      if (methods.some((m) => m.verificationMethod === 'SMS' && m.phoneNumber)) {
        const { token, hash } = createToken()
        await sendVerificationRequestEmail(reg, token)
        await setStatus(reg, 'AWAITING_VERIFICATION', {
          verificationTokenHash: hash,
          verificationExpiresAt: new Date(Date.now() + NEVER_VERIFIED_AFTER_DAYS * DAY_MS),
          verificationAttempts: 0,
          reminderSentAt: null,
          // Ré-entrée (retry admin) : l'ancienne vérification est périmée, le nouveau lien doit ouvrir l'écran START.
          gmbVerificationName: null,
          gmbLastError: null,
          gmbNextAttemptAt: null,
        })
        return
      }
      await toReview(reg, 'NO_VERIFICATION_METHOD', undefined)
      return
    }
    await startAutoVerification(reg, { sleep })
  } catch (err) {
    await handleFailure(reg, err, options)
  }
}

/**
 * Si Google a rendu la fiche publiable (hasVoiceOfMerchant) et fournit mapsUri : renseigne l'URL sur l'ArtitudeArtist,
 * passe en VERIFIED, envoie les dernières photos puis l'e-mail de fin. Ne modifie jamais isActive.
 */
export async function finalizeIfVerified(reg: Reg): Promise<boolean> {
  const name = reg.gmbLocationName
  if (!name || reg.status === 'VERIFIED') return false
  if (!(await hasVoiceOfMerchant(name))) return false
  const { mapsUri } = await getLocationMetadata(name)
  if (!mapsUri) return false
  if (!canTransition(reg.status as Status, 'VERIFIED')) return false

  if (reg.artitudeArtistId) {
    await prisma.artitudeArtist.update({ where: { id: reg.artitudeArtistId }, data: { googleBusinessProfileUrl: mapsUri } })
  }
  if (!(await setStatus(reg, 'VERIFIED', { gmbLastError: null, gmbNextAttemptAt: null }))) return false

  await safely('final photos', async () => {
    const { failed } = await uploadPendingPhotos(reg)
    if (failed.length > 0) await alertTeam('PHOTO_REJECTED', reg, `Photos refusées :\n${failed.join('\n')}`)
  })
  await safely('verified email', () => sendVerifiedEmail(reg, mapsUri))
  return true
}

async function createOnGoogle(reg: Reg, sleep: Sleep): Promise<boolean> {
  if (!reg.skipDuplicateCheck) {
    const candidates = await withRetry(
      () =>
        searchGoogleLocations(reg.businessName, {
          regionCode: reg.regionCode,
          languageCode: reg.language,
          postalCode: reg.postalCode,
          locality: reg.locality,
          addressLines: [reg.addressLine],
        }),
      sleep,
    )
    if (candidates.some((c) => isGoogleDuplicate(reg, c))) {
      await toReview(reg, 'GOOGLE_DUPLICATE', undefined)
      return false
    }
  }

  const since = new Date(Date.now() - DAY_MS)
  if ((await prisma.artitudeRegistration.count({ where: { gmbCreatedAt: { gte: since } } })) >= DAILY_CREATION_CAP) {
    await prisma.artitudeRegistration.update({ where: { id: reg.id }, data: { gmbNextAttemptAt: tomorrow() } })
    return false
  }

  const payload = buildLocationPayload({
    ...reg,
    publicAccess: reg.publicAccess as PublicAccess,
    hours: Array.isArray(reg.hours) ? (reg.hours as never) : [],
  })
  const { name } = await withRetry(() => createLocation(payload, reg.gmbRequestId), sleep)
  const createdAt = new Date()
  await prisma.artitudeRegistration.update({
    where: { id: reg.id },
    data: { gmbLocationName: name, gmbCreatedAt: createdAt, gmbLastError: null, gmbNextAttemptAt: null },
  })
  reg.gmbLocationName = name
  reg.gmbCreatedAt = createdAt
  return true
}

/**
 * Étape 3 : crée la fiche Google d'une inscription confirmée, envoie les photos et demande la vérification AUTO.
 * Ne lève jamais : tout est consigné en base ou par alerte. Un échec réessayable laisse la demande CONFIRMED
 * avec gmbNextAttemptAt au lendemain (le traitement quotidien relance puis alerte).
 */
export async function provisionRegistration(publicId: string, options: Options = {}): Promise<void> {
  const sleep = options.sleep ?? defaultSleep
  let lockedId: number | null = null
  try {
    const found = await prisma.artitudeRegistration.findUnique({ where: { publicId } })
    if (!found || found.status !== 'CONFIRMED') return

    const now = new Date()
    const claim = await prisma.artitudeRegistration.updateMany({
      where: {
        id: found.id,
        status: 'CONFIRMED',
        OR: [{ gmbLockedUntil: null }, { gmbLockedUntil: { lt: now } }],
      },
      data: { gmbLockedUntil: new Date(now.getTime() + LOCK_MS) },
    })
    if (claim.count === 0) return
    lockedId = found.id

    const reg = (await prisma.artitudeRegistration.findUnique({ where: { id: found.id } })) ?? found
    if (reg.status !== 'CONFIRMED') return

    try {
      if (!reg.gmbLocationName && !(await createOnGoogle(reg, sleep))) return
      await uploadPendingPhotos(reg)
      await prepareVerification(reg, { ...options, sleep })
      if ((reg.status as Status) === 'VERIFICATION_IN_PROGRESS') {
        try {
          await finalizeIfVerified(reg)
        } catch (err) {
          logFailure('verification check', err)
          if (isAuthFailure(err)) await reportAuthFailure(reg, options)
        }
      }
    } catch (err) {
      await handleFailure(reg, err, options)
    }
  } catch (err) {
    logFailure('provisioning', err)
  } finally {
    if (lockedId !== null) {
      await safely('lock release', () => prisma.artitudeRegistration.update({ where: { id: lockedId! }, data: { gmbLockedUntil: null } }))
    }
  }
}
