import { prisma } from '@/lib/prisma'
import { ArtistAlreadyListedError, HomonymArtistError, createArtistRecords } from './confirm'
import { provisionRegistration } from './provision'
import { canTransition, type Status } from './status'

export type RetryOptions = { linkArtistId?: number; forceNewArtist?: boolean; skipDuplicateCheck?: boolean }

async function loadInReview(publicId: string, target: Status) {
  const reg = await prisma.artitudeRegistration.findUnique({ where: { publicId } })
  if (!reg) throw new Error('Registration not found')
  if (reg.status !== 'NEEDS_REVIEW' || !canTransition(reg.status as Status, target)) {
    throw new Error(`Registration is ${reg.status}: only NEEDS_REVIEW can be moved to ${target}`)
  }
  return reg
}

/** Remet une demande en NEEDS_REVIEW à CONFIRMED (compteurs et verrou remis à zéro) et relance la création chez Google. */
export async function retryRegistration(publicId: string, options: RetryOptions = {}): Promise<void> {
  if (options.linkArtistId !== undefined && options.forceNewArtist) {
    throw new Error('Use either --link-artist or --new-artist, not both')
  }
  const reg = await loadInReview(publicId, 'CONFIRMED')

  if (reg.artitudeArtistId && (options.linkArtistId !== undefined || options.forceNewArtist)) {
    throw new Error('This registration already has an ArtitudeArtist: --link-artist and --new-artist do not apply, rerun without them')
  }

  if (!reg.artitudeArtistId) {
    try {
      await createArtistRecords(reg.id, { linkArtistId: options.linkArtistId, forceNewArtist: options.forceNewArtist })
    } catch (err) {
      if (err instanceof HomonymArtistError) {
        throw new Error('An Artist with the same name exists: rerun with --link-artist <id> or --new-artist')
      }
      if (err instanceof ArtistAlreadyListedError) {
        throw new Error('That Artist already has a Google listing: do not create a second one, use close-verified or reject instead')
      }
      throw err
    }
  }

  const res = await prisma.artitudeRegistration.updateMany({
    where: { id: reg.id, status: 'NEEDS_REVIEW' },
    data: {
      status: 'CONFIRMED',
      reviewReason: null,
      gmbAttemptCount: 0,
      gmbLastError: null,
      gmbNextAttemptAt: null,
      gmbLockedUntil: null,
      verificationExpiresAt: null,
      ...(options.skipDuplicateCheck ? { skipDuplicateCheck: true } : {}),
    },
  })
  if (res.count === 0) throw new Error('Registration status changed concurrently')
  await provisionRegistration(publicId)
}

/** Clôture manuelle : la fiche est publiée côté Google, l'URL Maps est renseignée sur l'ArtitudeArtist. */
export async function closeAsVerified(publicId: string, mapsUrl: string): Promise<void> {
  let parsed: URL
  try {
    parsed = new URL(mapsUrl)
  } catch {
    throw new Error('Invalid URL')
  }
  if (parsed.protocol !== 'https:') throw new Error('The Maps URL must start with https://')

  const reg = await loadInReview(publicId, 'VERIFIED')
  const artitudeArtistId = reg.artitudeArtistId
  if (!artitudeArtistId) throw new Error('No ArtitudeArtist yet: run retry (with --link-artist or --new-artist) first')

  await prisma.$transaction(async (tx) => {
    const res = await tx.artitudeRegistration.updateMany({
      where: { id: reg.id, status: 'NEEDS_REVIEW' },
      data: { status: 'VERIFIED', reviewReason: null, gmbLastError: null, gmbNextAttemptAt: null, gmbLockedUntil: null },
    })
    if (res.count === 0) throw new Error('Registration status changed concurrently')
    await tx.artitudeArtist.update({ where: { id: artitudeArtistId }, data: { googleBusinessProfileUrl: parsed.toString() } })
  })
}

/** Rejet : l'Artist et l'ArtitudeArtist déjà créés sont conservés. */
export async function closeAsRejected(publicId: string, reason: string): Promise<void> {
  const reg = await loadInReview(publicId, 'REJECTED')
  const res = await prisma.artitudeRegistration.updateMany({
    where: { id: reg.id, status: 'NEEDS_REVIEW' },
    data: { status: 'REJECTED', gmbLastError: reason.slice(0, 500) },
  })
  if (res.count === 0) throw new Error('Registration status changed concurrently')
}

/** Demandes en attente d'une décision (sans coordonnées de contact). */
export async function listNeedsReview() {
  return prisma.artitudeRegistration.findMany({
    where: { status: 'NEEDS_REVIEW' },
    orderBy: { createdAt: 'asc' },
    select: { publicId: true, businessName: true, locality: true, reviewReason: true, artitudeArtistId: true, gmbLocationName: true, createdAt: true },
  })
}
