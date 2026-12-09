import { prisma } from '@/lib/prisma'
import { deleteR2Prefix } from '@/lib/r2-client'
import { DAILY_CREATION_CAP, PURGE_AFTER_DAYS, RETRY_WINDOW_DAYS } from './config'
import { alertTeam, sendPendingReviewEmail, type AlertKind } from './notify'
import { finalizeIfVerified, provisionRegistration } from './provision'

const DAY_MS = 24 * 60 * 60 * 1000
const NEVER_VERIFIED_AFTER_DAYS = 60
const BATCH_LIMIT = 50
/** Délai de grâce avant de relancer une demande confirmée sans prochaine tentative planifiée. */
const NEW_CONFIRMATION_GRACE_MS = 60 * 60 * 1000

export type SweepReport = {
  retried: number
  escalated: number
  purged: number
  verified: number
  neverVerified: number
  dailyCapAlert: boolean
  errors: number
}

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
      confirmedAt: { lte: new Date(now.getTime() - RETRY_WINDOW_DAYS * DAY_MS) },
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

async function retryDue(now: Date, report: SweepReport): Promise<void> {
  const regs = await prisma.artitudeRegistration.findMany({
    where: {
      status: 'CONFIRMED',
      OR: [
        { gmbNextAttemptAt: { lte: now } },
        { gmbNextAttemptAt: null, confirmedAt: { lte: new Date(now.getTime() - NEW_CONFIRMATION_GRACE_MS) } },
      ],
    },
    orderBy: { confirmedAt: 'asc' },
    take: BATCH_LIMIT,
  })
  for (const reg of regs) {
    await guarded(report, 'retry', async () => {
      report.retried++
      await provisionRegistration(reg.publicId)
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
    where: { status: 'PENDING_CONFIRMATION', createdAt: { lte: new Date(now.getTime() - PURGE_AFTER_DAYS * DAY_MS) } },
    take: BATCH_LIMIT,
  })
  for (const reg of regs) {
    await guarded(report, 'purge', async () => {
      // Photos d'abord : si R2 échoue, la ligne reste et la suppression est retentée au prochain passage.
      await deleteR2Prefix(`ARTITUDE/${reg.publicId}/`)
      await deleteR2Prefix(`artists/${reg.publicId}/`)
      const res = await prisma.artitudeRegistration.deleteMany({ where: { id: reg.id, status: 'PENDING_CONFIRMATION' } })
      if (res.count > 0) report.purged++
    })
  }
}

async function checkVerifications(now: Date, report: SweepReport): Promise<void> {
  const regs = await prisma.artitudeRegistration.findMany({
    where: { status: { in: ['VERIFICATION_IN_PROGRESS', 'AWAITING_VERIFICATION'] } },
    take: BATCH_LIMIT * 4,
  })
  const limit = now.getTime() - NEVER_VERIFIED_AFTER_DAYS * DAY_MS
  for (const reg of regs) {
    await guarded(report, 'verification check', async () => {
      if (await finalizeIfVerified(reg)) {
        report.verified++
        return
      }
      const since = reg.gmbCreatedAt ?? reg.confirmedAt ?? reg.createdAt
      if (since.getTime() > limit) return
      if (!(await escalate(reg, 'NEVER_VERIFIED'))) return
      report.neverVerified++
      await safeAlert('NEVER_VERIFIED', reg, `Aucune vérification après ${NEVER_VERIFIED_AFTER_DAYS} jours. Aucune suppression chez Google.`)
    })
  }
}

/** Traitement quotidien : relances, escalades, alerte de plafond, purge et contrôle des vérifications. */
export async function runDailySweep(now: Date = new Date()): Promise<SweepReport> {
  const report: SweepReport = { retried: 0, escalated: 0, purged: 0, verified: 0, neverVerified: 0, dailyCapAlert: false, errors: 0 }
  const steps: Array<[string, () => Promise<void>]> = [
    ['escalation', () => escalatePersistentFailures(now, report)],
    ['retries', () => retryDue(now, report)],
    ['daily cap', () => alertIfCapBlocked(now, report)],
    ['purge', () => purgePending(now, report)],
    ['verifications', () => checkVerifications(now, report)],
  ]
  for (const [what, step] of steps) await guarded(report, what, step)
  return report
}
