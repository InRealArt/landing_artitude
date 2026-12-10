import { prisma } from '@/lib/prisma'
import { GmbApiError, completeVerification, fetchVerificationOptions, listVerifications, verifyLocation } from '@/lib/gmb/api'
import { MAX_VERIFICATION_OPERATIONS } from './config'
import { alertTeam, sendPendingReviewEmail, type AlertKind } from './notify'
import { finalizeIfVerified, logFailure, setStatus, startAutoVerification } from './provision'
import { hashToken } from './tokens'

/**
 * Vérification par SMS saisie par l'artiste (repli quand Google ne propose pas AUTO).
 * Le jeton clair n'est jamais stocké (seul son hash), le code saisi n'est ni stocké ni journalisé,
 * le numéro envoyé à Google est toujours celui de l'option renvoyée par Google, et rien d'identifiant
 * Google ni de numéro complet ne sort de ce module.
 *
 * Plafond : aucun champ dédié n'existe (pas de migration), donc verificationAttempts compte ensemble les envois
 * de SMS et les codes saisis (justes ou faux), plafonné à MAX_VERIFICATION_OPERATIONS par demande.
 * Le compteur est incrémenté de façon atomique AVANT l'appel Google : une erreur Google consomme donc une opération.
 */

type Reg = NonNullable<Awaited<ReturnType<typeof prisma.artitudeRegistration.findUnique>>>

export type VerificationState = 'START' | 'ENTER_CODE' | 'DONE' | 'EXPIRED' | 'INVALID' | 'TOO_MANY' | 'IN_REVIEW'
export type VerificationContext = { state: VerificationState; businessName?: string; maskedPhone?: string }

export type StartOutcome = 'SENT' | 'AUTO_STARTED' | 'NO_SMS_OPTION' | 'TOO_MANY_ATTEMPTS' | 'EXPIRED' | 'INVALID' | 'ALREADY_DONE' | 'IN_REVIEW' | 'ERROR'
export type SubmitOutcome =
  | 'COMPLETED' | 'WRONG_CODE' | 'INVALID_CODE_FORMAT' | 'NOT_STARTED' | 'TOO_MANY_ATTEMPTS'
  | 'EXPIRED' | 'INVALID' | 'ALREADY_DONE' | 'IN_REVIEW' | 'ERROR'

const PIN_FORMAT = /^\d{6}$/
const TOO_MANY_REASON = 'VERIFICATION_ATTEMPTS_EXCEEDED'

/** Numéro masqué pour l'affichage : indicatif éventuel et deux derniers chiffres seulement. */
export function maskPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  if (digits.length < 4) return '••'.slice(0, Math.max(digits.length, 2))
  const prefix = raw.trim().startsWith('+') ? `+${digits.slice(0, 2)} ` : ''
  return `${prefix}•• •• •• ${digits.slice(-2)}`
}

function stateOf(reg: Reg): VerificationState {
  if (reg.status === 'VERIFICATION_IN_PROGRESS' || reg.status === 'VERIFIED') return 'DONE'
  if (reg.status === 'NEEDS_REVIEW') return reg.reviewReason === TOO_MANY_REASON ? 'TOO_MANY' : 'IN_REVIEW'
  if (reg.status !== 'AWAITING_VERIFICATION') return 'INVALID'
  if (!reg.verificationExpiresAt || reg.verificationExpiresAt.getTime() < Date.now()) return 'EXPIRED'
  if (reg.verificationAttempts >= MAX_VERIFICATION_OPERATIONS) return 'TOO_MANY'
  return reg.gmbVerificationName ? 'ENTER_CODE' : 'START'
}

async function findByToken(token: string): Promise<Reg | null> {
  if (!token) return null
  return prisma.artitudeRegistration.findUnique({ where: { verificationTokenHash: hashToken(token) } })
}

export async function loadVerificationContext(token: string): Promise<VerificationContext> {
  const reg = await findByToken(token)
  if (!reg) return { state: 'INVALID' }
  const state = stateOf(reg)
  if (state === 'START' || state === 'ENTER_CODE') {
    return { state, businessName: reg.businessName, maskedPhone: maskPhone(reg.phone) }
  }
  return { state }
}

/** Passe la demande en NEEDS_REVIEW (une seule fois : atomique sur le statut) puis prévient l'équipe et l'artiste. */
async function escalate(reg: Reg, reason: AlertKind, detail?: string): Promise<void> {
  if (!(await setStatus(reg, 'NEEDS_REVIEW', { reviewReason: reason }))) return
  try {
    await alertTeam(reason, reg, detail)
  } catch (err) {
    logFailure('team alert', err)
  }
  try {
    await sendPendingReviewEmail(reg)
  } catch (err) {
    logFailure('pending review email', err)
  }
}

const escalateTooMany = (reg: Reg) =>
  escalate(reg, TOO_MANY_REASON, `Plus de ${MAX_VERIFICATION_OPERATIONS} opérations de vérification par SMS (envois et codes saisis).`)

/** Réserve une opération (atomique sur le statut et le plafond). Renvoie le nombre d'opérations après celle-ci, ou null si le plafond est atteint ou si le statut a changé. */
async function claimOperation(reg: Reg): Promise<number | null> {
  const res = await prisma.artitudeRegistration.updateMany({
    where: { id: reg.id, status: 'AWAITING_VERIFICATION', verificationAttempts: { lt: MAX_VERIFICATION_OPERATIONS } },
    data: { verificationAttempts: { increment: 1 } },
  })
  return res.count === 0 ? null : reg.verificationAttempts + 1
}

/** Garde commune : renvoie la demande si elle peut encore agir, sinon le résultat à renvoyer tel quel. */
async function gate(token: string): Promise<{ reg: Reg } | { outcome: 'INVALID' | 'EXPIRED' | 'ALREADY_DONE' | 'TOO_MANY_ATTEMPTS' | 'IN_REVIEW' }> {
  const reg = await findByToken(token)
  if (!reg) return { outcome: 'INVALID' }
  const state = stateOf(reg)
  if (state === 'INVALID' || state === 'EXPIRED' || state === 'IN_REVIEW') return { outcome: state }
  if (state === 'DONE') return { outcome: 'ALREADY_DONE' }
  if (state === 'TOO_MANY') {
    if (reg.status === 'AWAITING_VERIFICATION') await escalateTooMany(reg)
    return { outcome: 'TOO_MANY_ATTEMPTS' }
  }
  return { reg }
}

/** Opération perdue (plafond ou statut changé entre-temps) : on relit pour répondre juste. */
async function lostClaim(reg: Reg): Promise<'ALREADY_DONE' | 'TOO_MANY_ATTEMPTS'> {
  const fresh = await prisma.artitudeRegistration.findUnique({ where: { id: reg.id } })
  if (fresh && fresh.status === 'AWAITING_VERIFICATION') {
    await escalateTooMany(fresh)
    return 'TOO_MANY_ATTEMPTS'
  }
  return fresh && stateOf(fresh) === 'TOO_MANY' ? 'TOO_MANY_ATTEMPTS' : 'ALREADY_DONE'
}

async function reportGoogleFailure(reg: Reg, err: unknown): Promise<void> {
  logFailure('verification google call', err)
  if (err instanceof GmbApiError && err.auth) {
    try {
      await alertTeam('GOOGLE_AUTH', reg, 'Le jeton OAuth Google est refusé (invalid_grant ?) : renouveler GOOGLE_REFRESH_TOKEN.')
    } catch (alertErr) {
      logFailure('team alert', alertErr)
    }
  }
}

/** Demande (ou redemande) l'envoi du SMS par Google ; le numéro est toujours celui de l'option renvoyée par Google. */
export async function startVerification(token: string): Promise<{ outcome: StartOutcome }> {
  const g = await gate(token)
  if (!('reg' in g)) return { outcome: g.outcome }
  const { reg } = g
  if (!reg.gmbLocationName) return { outcome: 'INVALID' }
  if ((await claimOperation(reg)) === null) return { outcome: await lostClaim(reg) }

  try {
    const options = await fetchVerificationOptions(reg.gmbLocationName, reg.language)
    // Les options évoluent : AUTO (publication sans code) peut être apparue depuis l'e-mail et prime sur le SMS.
    if (options.some((o) => o.verificationMethod === 'AUTO')) {
      return { outcome: (await startAutoVerification(reg)) ? 'AUTO_STARTED' : 'ALREADY_DONE' }
    }
    const sms = options.find((o) => o.verificationMethod === 'SMS' && o.phoneNumber)
    if (!sms?.phoneNumber) {
      // Les options évoluent : ne pas escalader, l'artiste peut réessayer plus tard (le plafond d'opérations s'applique).
      return { outcome: 'NO_SMS_OPTION' }
    }
    const verification = await verifyLocation(reg.gmbLocationName, {
      method: 'SMS',
      languageCode: reg.language,
      phoneNumber: sms.phoneNumber,
    })
    if (!verification.name) {
      logFailure('verification start', new Error('missing verification name'))
      return { outcome: 'ERROR' }
    }
    const saved = await prisma.artitudeRegistration.updateMany({
      where: { id: reg.id, status: 'AWAITING_VERIFICATION' },
      data: { gmbVerificationName: verification.name, gmbLastError: null },
    })
    return { outcome: saved.count > 0 ? 'SENT' : 'ALREADY_DONE' }
  } catch (err) {
    await reportGoogleFailure(reg, err)
    return { outcome: 'ERROR' }
  }
}

/** Valide le code à 6 chiffres saisi par l'artiste. Le code n'est ni stocké ni journalisé. */
export async function submitCode(token: string, pin: string): Promise<{ outcome: SubmitOutcome; published?: boolean }> {
  const g = await gate(token)
  if (!('reg' in g)) return { outcome: g.outcome }
  const { reg } = g
  if (typeof pin !== 'string' || !PIN_FORMAT.test(pin)) return { outcome: 'INVALID_CODE_FORMAT' }
  if (!reg.gmbVerificationName) return { outcome: 'NOT_STARTED' }
  const operations = await claimOperation(reg)
  if (operations === null) return { outcome: await lostClaim(reg) }

  const rejected = async (): Promise<{ outcome: SubmitOutcome }> => {
    if (operations >= MAX_VERIFICATION_OPERATIONS) {
      await escalateTooMany(reg)
      return { outcome: 'TOO_MANY_ATTEMPTS' }
    }
    return { outcome: 'WRONG_CODE' }
  }
  try {
    let { state } = await completeVerification(reg.gmbVerificationName, pin)
    // Réponse 200 sans état : on ne présume pas du succès, on relit la vérification chez Google.
    if (state === undefined && reg.gmbLocationName) {
      const known = await listVerifications(reg.gmbLocationName)
      state = known.find((v) => v.name === reg.gmbVerificationName)?.state
    }
    // Tout autre état que COMPLETED (FAILED, PENDING, introuvable) : code non accepté, jamais de bascule.
    if (state !== 'COMPLETED') {
      logFailure('verification code', new Error('not completed'))
      return await rejected()
    }
  } catch (err) {
    if (err instanceof GmbApiError && err.status === 400 && !err.retryable && !err.auth) {
      logFailure('verification code', err)
      return await rejected()
    }
    await reportGoogleFailure(reg, err)
    return { outcome: 'ERROR' }
  }

  if (!(await setStatus(reg, 'VERIFICATION_IN_PROGRESS', { gmbLastError: null }))) return { outcome: 'ALREADY_DONE' }
  // La publication prend en général 2 à 3 h : le balayage quotidien finalise si ce n'est pas déjà le cas.
  let published = false
  try {
    published = await finalizeIfVerified(reg)
  } catch (err) {
    logFailure('verification check', err)
  }
  return { outcome: 'COMPLETED', published }
}
