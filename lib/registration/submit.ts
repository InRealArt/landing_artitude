import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { prisma } from '@/lib/prisma'
import { uploadToR2, deleteR2Prefix, r2PrefixExists } from '@/lib/r2-client'
import { geocode } from '@/lib/geocode'
import { CONFIRMATION_TTL_DAYS, RESEND_MIN_INTERVAL_MINUTES } from './config'
import { createToken } from './tokens'
import { sendConfirmationEmail } from './notify'
import { artistPrefix, chooseR2Folder, photoPrefix } from './r2-folder'
import type { PhotoFile, RegistrationInput } from './parse'

const DAY_MS = 24 * 60 * 60 * 1000

const R2_FOLDERS: Record<string, string> = {
  cover: 'cover/main', exterior1: 'exterior/1', exterior2: 'exterior/2', exterior3: 'exterior/3',
  interior1: 'interior/1', interior2: 'interior/2', interior3: 'interior/3', interior4: 'interior/4',
  owner: 'owner/main',
  artwork1: 'artworks/1', artwork2: 'artworks/2', artwork3: 'artworks/3', artwork4: 'artworks/4', artwork5: 'artworks/5',
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

/** La demande est enregistrée mais l'e-mail de confirmation n'est pas parti. */
export class EmailFailedError extends Error {
  readonly code = 'EMAIL_FAILED'
  constructor(cause: unknown) {
    super('Confirmation email could not be sent', { cause })
  }
}

function expiryDate(): Date {
  return new Date(Date.now() + CONFIRMATION_TTL_DAYS * DAY_MS)
}

/** Nouveau jeton + envoi de l'e-mail ; confirmationSentAt n'est renseigné qu'après un envoi réussi. */
async function issueConfirmation(reg: Parameters<typeof sendConfirmationEmail>[0] & { id: number }, existing: boolean): Promise<void> {
  const { token, hash } = createToken()
  if (existing) {
    await prisma.artitudeRegistration.update({
      where: { id: reg.id },
      data: { confirmationTokenHash: hash, confirmationExpiresAt: expiryDate() },
    })
  }
  try {
    await sendConfirmationEmail(reg, token)
  } catch (err) {
    // Jamais d'adresse ni de jeton dans les journaux.
    console.error('[registration] confirmation email failed:', err instanceof Error ? err.name : 'unknown error')
    throw new EmailFailedError(err)
  }
  await prisma.artitudeRegistration.update({ where: { id: reg.id }, data: { confirmationSentAt: new Date() } })
}

export async function submitRegistration(input: RegistrationInput, photos: PhotoFile[]): Promise<{ publicId: string }> {
  const rows = await prisma.artitudeRegistration.findMany({
    where: { contactEmail: input.email },
    orderBy: { createdAt: 'desc' },
  })

  const pending = rows.find((r) => r.status === 'PENDING_CONFIRMATION')
  if (pending) {
    // Même e-mail en attente : nouveau lien, données et photos inchangées.
    await issueConfirmation(pending, true)
    return { publicId: pending.publicId }
  }
  // Déjà traitée (confirmée, en cours, refusée...) : aucune action, succès générique.
  if (rows.length > 0) return { publicId: rows[0].publicId }

  const publicId = randomUUID()
  // Convention historique ARTITUDE/<Prénom Nom>/ ; suffixe si le dossier existe déjà (jamais d'écrasement).
  // Avant tout envoi : si la vérification échoue, rien n'a été écrit et il n'y a rien à nettoyer.
  const r2Folder = await chooseR2Folder(publicId, input.firstName, input.lastName, r2PrefixExists)
  const photoDir = photoPrefix(r2Folder)
  const artistDir = artistPrefix(r2Folder)

  let uploads: Array<readonly [string, string]>
  let artistImageUrl: string
  let coords: { lat: number; lng: number } | null
  try {
    const owner = photos.find((p) => p.key === 'owner')!
    ;[uploads, artistImageUrl, coords] = await Promise.all([
      Promise.all(photos.map(async ({ key, file }) => {
        const url = await uploadToR2({
          key: `${photoDir}${R2_FOLDERS[key]}.${EXT[file.type] ?? 'jpg'}`,
          body: Buffer.from(await file.arrayBuffer()),
          contentType: file.type,
        })
        return [key, url] as const
      })),
      (async () => {
        const webp = await sharp(Buffer.from(await owner.file.arrayBuffer())).webp().toBuffer()
        return uploadToR2({ key: `${artistDir}${r2Folder}.webp`, body: webp, contentType: 'image/webp' })
      })(),
      geocode(input.addressLine, input.postalCode, input.locality, input.regionCode),
    ])
  } catch (err) {
    await cleanup([photoDir, artistDir])
    throw err
  }

  const url = new Map(uploads)
  const urls = (prefix: string) => [...url.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v)
  const now = new Date()
  const { token, hash } = createToken()

  let row
  try {
    row = await prisma.artitudeRegistration.create({
      data: {
        publicId,
        status: 'PENDING_CONFIRMATION',
        firstName: input.firstName,
        lastName: input.lastName,
        contactEmail: input.email,
        language: input.language,
        discipline: input.discipline,
        businessName: input.businessName,
        businessDescription: input.businessDescription,
        addressLine: input.addressLine,
        postalCode: input.postalCode,
        locality: input.locality,
        regionCode: input.regionCode,
        phone: input.phone,
        websiteUri: input.websiteUri,
        hours: input.hours,
        latitude: coords?.lat,
        longitude: coords?.lng,
        publicAccess: input.publicAccess,
        photoUrls: {
          cover: url.get('cover') as string,
          exterior: urls('exterior'),
          interior: urls('interior'),
          owner: url.get('owner') as string,
          artworks: urls('artwork'),
          r2Folder,
        },
        artistImageUrl,
        termsAcceptedAt: now,
        newsletterConsentAt: input.newsletterConsent ? now : null,
        confirmationTokenHash: hash,
        confirmationExpiresAt: expiryDate(),
      },
    })
  } catch (err) {
    await cleanup([photoDir, artistDir])
    throw err
  }

  // La ligne et les photos restent même si l'e-mail échoue : l'artiste peut soumettre de nouveau.
  try {
    await sendConfirmationEmail(row, token)
  } catch (err) {
    console.error('[registration] confirmation email failed:', err instanceof Error ? err.name : 'unknown error')
    throw new EmailFailedError(err)
  }
  await prisma.artitudeRegistration.update({ where: { id: row.id }, data: { confirmationSentAt: new Date() } })
  return { publicId }
}

async function cleanup(prefixes: string[]): Promise<void> {
  for (const p of prefixes) {
    try {
      await deleteR2Prefix(p)
    } catch (err) {
      console.error('[registration] R2 cleanup failed:', err instanceof Error ? err.name : 'unknown error')
    }
  }
}

/** Renvoie un lien de confirmation. Ne révèle rien : aucune erreur n'en sort, adresse inconnue incluse. */
export async function resendConfirmation(email: string): Promise<void> {
  try {
    const normalized = email.trim().toLowerCase()
    if (!normalized) return
    const reg = await prisma.artitudeRegistration.findFirst({
      where: { contactEmail: normalized, status: 'PENDING_CONFIRMATION' },
      orderBy: { createdAt: 'desc' },
    })
    if (!reg) return
    const sentAt = reg.confirmationSentAt
    if (sentAt && Date.now() - sentAt.getTime() < RESEND_MIN_INTERVAL_MINUTES * 60_000) return
    await issueConfirmation(reg, true)
  } catch (err) {
    console.error('[registration] resend failed:', err instanceof Error ? err.name : 'unknown error')
  }
}
