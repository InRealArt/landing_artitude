import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { addContactToBrevo } from '@/lib/brevo'
import { hashToken } from './tokens'
import { alertTeam, sendPendingReviewEmail } from './notify'

export type ConfirmOutcome = 'CONFIRMED' | 'NEEDS_REVIEW' | 'ALREADY_DONE' | 'EXPIRED' | 'INVALID'

type PhotoUrls = { cover?: string; exterior?: string[]; interior?: string[]; owner?: string; artworks?: string[]; r2Folder?: string }

const isUniqueViolation = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002'

/** Journal sans donnée personnelle : seul le nom de l'erreur est consigné. */
function logFailure(what: string, err: unknown): void {
  console.error(`[registration] ${what} failed:`, err instanceof Error ? err.name : 'unknown error')
}

type Db = Pick<typeof prisma, 'artist'>

async function findNameMatch(db: Db, firstName: string, lastName: string) {
  return db.artist.findFirst({
    where: {
      name: { equals: firstName, mode: 'insensitive' },
      surname: { equals: lastName, mode: 'insensitive' },
    },
  })
}

/** Un Artist de même nom existe : aucun rattachement automatique par le nom seul. */
export class HomonymArtistError extends Error {
  readonly code = 'HOMONYM_ARTIST'
  constructor() {
    super('An Artist with the same name exists: pass linkArtistId or forceNewArtist')
  }
}

/** L'ArtitudeArtist visé a déjà une fiche Google : en créer une seconde donnerait deux fiches pour un même artiste. */
export class ArtistAlreadyListedError extends Error {
  readonly code = 'ARTIST_ALREADY_LISTED'
  constructor() {
    super('The linked ArtitudeArtist already has a Google Business Profile URL: no second listing will be created')
  }
}

/**
 * Crée (ou rattache) l'Artist, l'ArtitudeArtist et ses images, puis relie l'inscription. Idempotent et atomique :
 * tout se fait dans une seule transaction, un échec ne laisse rien derrière lui.
 * linkArtistId : rattache un Artist existant. forceNewArtist : crée un Artist même si le nom existe déjà.
 * Sans option et si un homonyme existe : HomonymArtistError (jamais de rattachement par le nom seul).
 */
export async function createArtistRecords(
  registrationId: number,
  options: { linkArtistId?: number; forceNewArtist?: boolean } = {},
): Promise<void> {
  try {
    await createArtistRecordsOnce(registrationId, options)
  } catch (err) {
    // Course sur la contrainte unique (un autre appel vient de créer la fiche) : un nouvel essai la retrouve.
    if (!isUniqueViolation(err)) throw err
    await createArtistRecordsOnce(registrationId, options)
  }
}

async function createArtistRecordsOnce(
  registrationId: number,
  options: { linkArtistId?: number; forceNewArtist?: boolean },
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const reg = await tx.artitudeRegistration.findUnique({ where: { id: registrationId } })
    if (!reg || reg.artitudeArtistId) return

    const country = await tx.country.findUnique({ where: { code: reg.regionCode } })
    const countryCode = country ? reg.regionCode : undefined

    let artistId = options.linkArtistId
    if (artistId === undefined) {
      if (!options.forceNewArtist && (await findNameMatch(tx, reg.firstName, reg.lastName))) throw new HomonymArtistError()
      const artist = await tx.artist.create({
        data: {
          name: reg.firstName,
          surname: reg.lastName,
          description: reg.businessDescription,
          publicKey: randomUUID(),
          imageUrl: reg.artistImageUrl,
          countryCode,
        },
      })
      artistId = artist.id
    }

    let artitudeArtist = await tx.artitudeArtist.findUnique({ where: { artistId } })
    if (artitudeArtist && options.linkArtistId !== undefined && artitudeArtist.googleBusinessProfileUrl?.trim()) {
      throw new ArtistAlreadyListedError()
    }
    if (!artitudeArtist) {
      artitudeArtist = await tx.artitudeArtist.create({
        data: {
          artistId,
          addressLine1: reg.addressLine,
          postalCode: reg.postalCode,
          city: reg.locality,
          countryCode,
          latitude: reg.latitude ?? undefined,
          longitude: reg.longitude ?? undefined,
          phoneNumber: reg.phone,
          websiteUrl: reg.websiteUri || undefined,
          googleBusinessProfileUrl: '',
          openingHours: reg.hours as object,
        },
      })
    }

    const existingImages = await tx.artitudeArtistImages.findUnique({ where: { artitudeArtistId: artitudeArtist.id } })
    if (!existingImages) {
      const photos = (reg.photoUrls ?? {}) as PhotoUrls
      await tx.artitudeArtistImages.create({
        data: {
          artitudeArtistId: artitudeArtist.id,
          coverImage: photos.cover,
          exteriorImages: photos.exterior ?? [],
          interiorImages: photos.interior ?? [],
          artistImages: photos.owner ? [photos.owner] : [],
          otherImages: photos.artworks ?? [],
        },
      })
    }

    await tx.artitudeRegistration.update({
      where: { id: registrationId },
      data: { artitudeArtistId: artitudeArtist.id },
    })
  })
}

/**
 * Confirme l'inscription à partir du jeton reçu par e-mail. Appelé uniquement par le POST de la page :
 * ouvrir le lien ne confirme rien. Le hash du jeton reste en base (inutilisable seul) pour répondre
 * ALREADY_DONE à un second clic ; seule l'échéance est effacée.
 */
export async function confirmRegistration(token: string): Promise<{ outcome: ConfirmOutcome; publicId?: string }> {
  const reg = await prisma.artitudeRegistration.findUnique({ where: { confirmationTokenHash: hashToken(token) } })
  if (!reg) return { outcome: 'INVALID' }
  if (reg.status !== 'PENDING_CONFIRMATION') return { outcome: 'ALREADY_DONE' }
  if (!reg.confirmationExpiresAt || reg.confirmationExpiresAt.getTime() < Date.now()) return { outcome: 'EXPIRED' }

  const nameMatch = await findNameMatch(prisma, reg.firstName, reg.lastName)
  const closed = reg.publicAccess === 'NO'
  const status = nameMatch || closed ? 'NEEDS_REVIEW' : 'CONFIRMED'
  const reviewReason = nameMatch ? 'NAME_MATCH' : closed ? 'CLOSED_TO_PUBLIC' : null

  const previousExpiry = reg.confirmationExpiresAt

  // Prise de verrou atomique : deux clics simultanés ne confirment qu'une fois.
  const claim = await prisma.artitudeRegistration.updateMany({
    where: { id: reg.id, status: 'PENDING_CONFIRMATION' },
    data: { status, reviewReason, confirmedAt: new Date(), confirmationExpiresAt: null },
  })
  if (claim.count === 0) return { outcome: 'ALREADY_DONE' }

  if (!nameMatch) {
    try {
      await createArtistRecords(reg.id)
    } catch (err) {
      // Remise en attente : l'artiste peut recliquer sur le même lien.
      await prisma.artitudeRegistration.update({
        where: { id: reg.id },
        data: { status: 'PENDING_CONFIRMATION', reviewReason: null, confirmedAt: null, confirmationExpiresAt: previousExpiry },
      })
      throw err
    }
  }

  if (reg.newsletterConsentAt) {
    try {
      await addContactToBrevo(reg.contactEmail, reg.language, 'Artitude Registration')
    } catch (err) {
      logFailure('newsletter subscription', err)
    }
  }

  if (status === 'NEEDS_REVIEW') {
    try {
      await alertTeam(nameMatch ? 'NAME_MATCH' : 'CLOSED_TO_PUBLIC', reg, nameMatch ? 'Un Artist de même nom existe déjà : ni rattachement ni création automatiques.' : undefined)
    } catch (err) {
      logFailure('team alert', err)
    }
    try {
      await sendPendingReviewEmail(reg)
    } catch (err) {
      logFailure('pending review email', err)
    }
    return { outcome: 'NEEDS_REVIEW' }
  }
  return { outcome: 'CONFIRMED', publicId: reg.publicId }
}
