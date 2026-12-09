import { prisma } from '@/lib/prisma'
import { GmbApiError, fetchVerificationOptions } from '@/lib/gmb/api'
import { deleteR2Keys } from '@/lib/r2-client'
import { DAILY_CREATION_CAP, NEVER_VERIFIED_AFTER_DAYS, PURGE_AFTER_DAYS, RETRY_WINDOW_DAYS, VERIFICATION_REMINDER_AFTER_DAYS } from './config'
import { alertTeam, sendPendingReviewEmail, sendVerificationRequestEmail, type AlertKind } from './notify'
import { createToken } from './tokens'
import { artistPrefix, photoPrefix, purgeNotAfter, r2FolderOf, recordedR2Keys } from './r2-folder'
import { finalizeIfVerified, provisionRegistration, startAutoVerification } from './provision'

const DAY_MS = 24 * 60 * 60 * 1000
const BATCH_LIMIT = 50
/** Aucune nouvelle relance ne démarre au-delà de ce délai (maxDuration de la route : 300 s). */
const RETRY_BUDGET_MS = 240 * 1000
/** Tolérance : gmbNextAttemptAt est posé à Date.now()+24 h en cours de passage, donc légèrement après l'heure du passage suivant. */
const DUE_TOLERANCE_MS = 2 * 60 * 60 * 1000
/** Délai de grâce avant de relancer une demande confirmée sans prochaine tentative planifiée. */
const NEW_CONFIRMATION_GRACE_MS = 60 * 60 * 1000

export type SweepReport = {
  retried: number
  escalated: number
  purged: number
  verified: number
  neverVerified: number
  /** Rappels de vérification par SMS envoyés pendant ce passage. */
  reminded: number
  /** Demandes en AWAITING_VERIFICATION (SMS jamais demandé) pour lesquelles AUTO est apparue et a été lancée. */
  autoStarted: number
  dailyCapAlert: boolean
  /** Une alerte GOOGLE_AUTH a été envoyée pendant ce passage (jeton OAuth refusé). */
  authAlert: boolean
  errors: number
}

/** Partage entre les étapes d'un passage : l'alerte OAuth part au plus une fois. */
type Auth = { failed: boolean; notify: (reg: Reg) => Promise<void> }

type Reg = NonNullable<Awaited<ReturnType<typeof prisma.artitudeRegistration.findFirst>>>

/** Journal sans donnée personnelle : seul le nom de l'erreur est consigné. */
function logFailure(what: string, err: unknown): void {
  console.error(`[registration-sweep] ${what} failed:`, err instanceof Error ? err.name : 'unknown error')
}

/** Exécute une étape pour une demande ; une erreur est comptée et n'arrête pas les suivantes. */
async function guarded(report: SweepReport, what: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn()
  } catch (err) {
    report.errors++
    logFailure(what, err)
  }
}

async function safeAlert(kind: AlertKind, reg: Reg, detail?: string): Promise<void> {
  try {
    await alertTeam(kind, reg, detail)
  } catch (err) {
    logFailure('team alert', err)
  }
}

/** Passe la demande en NEEDS_REVIEW (atomique sur le statut courant). Renvoie false si une autre exécution l'a déjà fait. */
async function escalate(reg: Reg, reason: AlertKind): Promise<boolean> {
  const res = await prisma.artitudeRegistration.updateMany({
    where: { id: reg.id, status: reg.status },
    data: { status: 'NEEDS_REVIEW', reviewReason: reason },
  })
  if (res.count === 0) return false
  reg.status = 'NEEDS_REVIEW'
  reg.reviewReason = reason
  return true
}

async function escalatePersistentFailures(now: Date, report: SweepReport): Promise<void> {
  const regs = await prisma.artitudeRegistration.findMany({
    where: {
      status: 'CONFIRMED',
      gmbLastError: { not: null },
      // Un échec par passage quotidien : 7 échecs ≈ RETRY_WINDOW_DAYS jours. Le compteur est remis à zéro par « retry ».
      gmbAttemptCount: { gte: RETRY_WINDOW_DAYS },
    },
    take: BATCH_LIMIT,
  })
  for (const reg of regs) {
    await guarded(report, 'persistent failure escalation', async () => {
      if (!(await escalate(reg, 'PERSISTENT_FAILURE'))) return
      report.escalated++
      await safeAlert('PERSISTENT_FAILURE', reg, `Échec depuis plus de ${RETRY_WINDOW_DAYS} jours.`)
      try {
        await sendPendingReviewEmail(reg)
      } catch (err) {
        logFailure('pending review email', err)
      }
    })
  }
}

async function retryDue(now: Date, report: SweepReport, outOfBudget: () => boolean, auth: Auth): Promise<void> {
  const regs = await prisma.artitudeRegistration.findMany({
    where: {
      status: 'CONFIRMED',
      OR: [
        { gmbNextAttemptAt: { lte: new Date(now.getTime() + DUE_TOLERANCE_MS) } },
        { gmbNextAttemptAt: null, confirmedAt: { lte: new Date(now.getTime() - NEW_CONFIRMATION_GRACE_MS) } },
      ],
    },
    orderBy: { confirmedAt: 'asc' },
    take: BATCH_LIMIT,
  })
  for (const reg of regs) {
    // Jeton OAuth refusé : les relances suivantes échoueraient de la même façon, elles restent dues au prochain passage.
    if (outOfBudget() || auth.failed) break
    await guarded(report, 'retry', async () => {
      report.retried++
      await provisionRegistration(reg.publicId, { onAuthFailure: auth.notify })
    })
  }
}

/** Une alerte par passage si le plafond de créations des dernières 24 h est atteint et que des demandes attendent. */
async function alertIfCapBlocked(now: Date, report: SweepReport): Promise<void> {
  const created = await prisma.artitudeRegistration.count({ where: { gmbCreatedAt: { gte: new Date(now.getTime() - DAY_MS) } } })
  if (created < DAILY_CREATION_CAP) return
  const waiting = { status: 'CONFIRMED' as const, gmbLocationName: null }
  const first = await prisma.artitudeRegistration.findFirst({ where: waiting, orderBy: { confirmedAt: 'asc' } })
  if (!first) return
  const count = await prisma.artitudeRegistration.count({ where: waiting })
  report.dailyCapAlert = true
  await safeAlert('DAILY_CAP', first, `${created} fiches créées sur 24 h (plafond ${DAILY_CREATION_CAP}). ${count} demande(s) en attente, la première est jointe.`)
}

async function purgePending(now: Date, report: SweepReport): Promise<void> {
  const regs = await prisma.artitudeRegistration.findMany({
    where: {
      status: 'PENDING_CONFIRMATION',
      createdAt: { lte: new Date(now.getTime() - PURGE_AFTER_DAYS * DAY_MS) },
      // Une nouvelle soumission (lien encore valide) ne doit pas être purgée.
      OR: [{ confirmationExpiresAt: null }, { confirmationExpiresAt: { lt: now } }],
    },
    take: BATCH_LIMIT,
  })
  for (const reg of regs) {
    await guarded(report, 'purge', async () => {
      // Photos d'abord : si R2 échoue, la ligne reste et la suppression est retentée au prochain passage.
      // Le dossier a été vide à la création mais a pu être réutilisé depuis (même nom, autre flux, administrateur) :
      // on ne supprime donc que les fichiers enregistrés pour cette demande et non modifiés depuis sa création.
      // Anciennes lignes sans r2Folder : dossier = publicId.
      const folder = r2FolderOf(reg.photoUrls) ?? reg.publicId
      const shared = await prisma.artitudeRegistration.count({
        where: { id: { not: reg.id }, photoUrls: { path: ['r2Folder'], equals: folder } },
      })
      if (shared > 0) {
        // Une autre inscription a le même dossier (course à la soumission) : rien n'est supprimé côté R2.
        await safeAlert('R2_PURGE_SKIPPED', reg, `Le dossier R2 « ${folder} » est partagé avec une autre inscription : photos non supprimées, à vérifier à la main.`)
      } else {
        const keys = recordedR2Keys(reg.photoUrls, reg.artistImageUrl)
        const notAfter = purgeNotAfter(reg.createdAt)
        await deleteR2Keys(photoPrefix(folder), keys, notAfter)
        await deleteR2Keys(artistPrefix(folder), keys, notAfter)
      }
      const res = await prisma.artitudeRegistration.deleteMany({ where: { id: reg.id, status: 'PENDING_CONFIRMATION' } })
      if (res.count > 0) report.purged++
    })
  }
}

async function checkVerifications(now: Date, report: SweepReport, auth: Auth): Promise<void> {
  const regs = await prisma.artitudeRegistration.findMany({
    where: { status: { in: ['VERIFICATION_IN_PROGRESS', 'AWAITING_VERIFICATION'] } },
    take: BATCH_LIMIT * 4,
  })
  for (const reg of regs) {
    await guarded(report, 'verification check', async () => {
      // Une erreur de contrôle ne doit jamais empêcher le contrôle des 60 jours ci-dessous.
      try {
        if (await finalizeIfVerified(reg)) {
          report.verified++
          return
        }
      } catch (err) {
        report.errors++
        logFailure('verification check', err)
        if (err instanceof GmbApiError && err.auth) {
          await auth.notify(reg)
        } else if (err instanceof GmbApiError && !err.retryable) {
          // Fiche supprimée ou suspendue côté Google (404/403...) : inutile de réessayer indéfiniment.
          if (!(await escalate(reg, 'GOOGLE_REJECTED'))) return
          report.escalated++
          await safeAlert('GOOGLE_REJECTED', reg, `Google a refusé le contrôle de vérification (HTTP ${err.status}).`)
          return
        }
      }
      // verificationExpiresAt est posé à l'entrée en VERIFICATION_IN_PROGRESS ; repli pour les lignes antérieures.
      const expiresAt =
        reg.verificationExpiresAt ??
        new Date((reg.gmbCreatedAt ?? reg.confirmedAt ?? reg.createdAt).getTime() + NEVER_VERIFIED_AFTER_DAYS * DAY_MS)
      if (expiresAt.getTime() > now.getTime()) return
      if (!(await escalate(reg, 'NEVER_VERIFIED'))) return
      report.neverVerified++
      await safeAlert('NEVER_VERIFIED', reg, `Aucune vérification après ${NEVER_VERIFIED_AFTER_DAYS} jours. Aucune suppression chez Google.`)
    })
  }
}

/**
 * Les options de vérification évoluent (SMS au début, AUTO environ 30 min plus tard) : pour les demandes en attente
 * dont l'artiste n'a jamais demandé le SMS, lance AUTO dès qu'elle est proposée. Une erreur Google n'arrête pas le lot.
 */
async function startAutoWhenAvailable(report: SweepReport, auth: Auth): Promise<void> {
  const regs = await prisma.artitudeRegistration.findMany({
    where: { status: 'AWAITING_VERIFICATION', gmbVerificationName: null },
    take: BATCH_LIMIT,
  })
  for (const reg of regs) {
    if (auth.failed) break
    await guarded(report, 'auto verification', async () => {
      if (!reg.gmbLocationName) return
      try {
        const options = await fetchVerificationOptions(reg.gmbLocationName, reg.language)
        if (!options.some((o) => o.verificationMethod === 'AUTO')) return
        if (await startAutoVerification(reg, { retry: false })) report.autoStarted++
      } catch (err) {
        if (err instanceof GmbApiError && err.auth) {
          await auth.notify(reg)
          return
        }
        throw err
      }
    })
  }
}

/**
 * Un seul rappel pour les demandes en AWAITING_VERIFICATION dont l'artiste n'a pas lancé le SMS depuis 3 jours.
 * L'entrée en AWAITING est datée par verificationExpiresAt (= entrée + 60 jours). Le jeton clair n'étant pas stocké,
 * le rappel porte un nouveau jeton (l'ancien lien cesse de fonctionner). Si l'envoi échoue, l'ancien jeton est
 * rétabli et le rappel sera retenté au prochain passage.
 */
async function remindVerifications(now: Date, report: SweepReport): Promise<void> {
  const horizon = new Date(now.getTime() + (NEVER_VERIFIED_AFTER_DAYS - VERIFICATION_REMINDER_AFTER_DAYS) * DAY_MS)
  const regs = await prisma.artitudeRegistration.findMany({
    where: { status: 'AWAITING_VERIFICATION', reminderSentAt: null, gmbVerificationName: null, verificationExpiresAt: { lte: horizon } },
    take: BATCH_LIMIT,
  })
  for (const reg of regs) {
    await guarded(report, 'verification reminder', async () => {
      if (!reg.verificationExpiresAt || reg.verificationExpiresAt.getTime() <= now.getTime()) return
      const previous = reg.verificationTokenHash
      const { token, hash } = createToken()
      const claim = await prisma.artitudeRegistration.updateMany({
        where: { id: reg.id, status: 'AWAITING_VERIFICATION', reminderSentAt: null, gmbVerificationName: null, verificationTokenHash: previous },
        data: { verificationTokenHash: hash, reminderSentAt: now },
      })
      if (claim.count === 0) return
      try {
        await sendVerificationRequestEmail(reg, token)
        report.reminded++
      } catch (err) {
        await prisma.artitudeRegistration.updateMany({
          where: { id: reg.id, verificationTokenHash: hash },
          data: { verificationTokenHash: previous, reminderSentAt: null },
        })
        throw err
      }
    })
  }
}

/** Traitement quotidien : relances, escalades, alerte de plafond, purge et contrôle des vérifications. */
export async function runDailySweep(
  now: Date = new Date(),
  options: { clock?: () => number; retryBudgetMs?: number } = {},
): Promise<SweepReport> {
  const clock = options.clock ?? Date.now
  const startedAt = clock()
  const budget = options.retryBudgetMs ?? RETRY_BUDGET_MS
  const outOfBudget = () => clock() - startedAt >= budget
  const report: SweepReport = { retried: 0, escalated: 0, purged: 0, verified: 0, neverVerified: 0, reminded: 0, autoStarted: 0, dailyCapAlert: false, authAlert: false, errors: 0 }
  const auth: Auth = {
    failed: false,
    notify: async (reg) => {
      if (auth.failed) return
      auth.failed = true
      report.authAlert = true
      await safeAlert('GOOGLE_AUTH', reg, 'Le jeton OAuth Google est refusé (invalid_grant ?) : renouveler GOOGLE_REFRESH_TOKEN. Les demandes restent en attente et seront relancées dès que le jeton sera corrigé.')
    },
  }
  const steps: Array<[string, () => Promise<void>]> = [
    ['escalation', () => escalatePersistentFailures(now, report)],
    ['purge', () => purgePending(now, report)],
    ['verifications', () => checkVerifications(now, report, auth)],
    ['auto verification', () => startAutoWhenAvailable(report, auth)],
    ['verification reminders', () => remindVerifications(now, report)],
    ['daily cap', () => alertIfCapBlocked(now, report)],
    // Les relances (longues) passent en dernier : elles ne doivent jamais empêcher la purge ni les contrôles.
    ['retries', () => retryDue(now, report, outOfBudget, auth)],
  ]
  for (const [what, step] of steps) await guarded(report, what, step)
  return report
}
