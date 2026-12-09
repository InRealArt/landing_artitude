import type { PublicAccess } from '@/lib/gmb/location-payload'

export const MAX_PHOTO_SIZE = 1 * 1024 * 1024 // 1 MB
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp'])

export type PhotoFile = { key: string; file: File; label: string }

export type HoursEntry = { day: string; open: boolean; openTime: string; closeTime: string }

export type RegistrationInput = {
  firstName: string
  lastName: string
  email: string
  language: 'fr' | 'en'
  discipline: string
  businessName: string
  businessDescription: string
  addressLine: string
  postalCode: string
  locality: string
  regionCode: string
  phone: string
  websiteUri: string | null
  hours: HoursEntry[]
  publicAccess: PublicAccess
  newsletterConsent: boolean
  turnstileToken: string
}

export type ParseResult =
  | { ok: true; data: RegistrationInput; photos: PhotoFile[] }
  | { ok: false; error: string }

const PHOTO_FIELDS: Array<{ field: string; key: string; label: string }> = [
  { field: 'photoCover', key: 'cover', label: 'Extérieur principale' },
  { field: 'photoExterior1', key: 'exterior1', label: 'Extérieur secondaire 1' },
  { field: 'photoExterior2', key: 'exterior2', label: 'Extérieur secondaire 2' },
  { field: 'photoExterior3', key: 'exterior3', label: 'Extérieur secondaire 3' },
  { field: 'photoInterior1', key: 'interior1', label: 'Intérieur 1' },
  { field: 'photoInterior2', key: 'interior2', label: 'Intérieur 2' },
  { field: 'photoInterior3', key: 'interior3', label: 'Intérieur 3' },
  { field: 'photoInterior4', key: 'interior4', label: 'Intérieur 4' },
  { field: 'photoOwner', key: 'owner', label: 'Propriétaire' },
  { field: 'photoArtwork1', key: 'artwork1', label: 'Œuvre 1' },
  { field: 'photoArtwork2', key: 'artwork2', label: 'Œuvre 2' },
  { field: 'photoArtwork3', key: 'artwork3', label: 'Œuvre 3' },
  { field: 'photoArtwork4', key: 'artwork4', label: 'Œuvre 4' },
  { field: 'photoArtwork5', key: 'artwork5', label: 'Œuvre 5' },
]

/**
 * Contrôles des photos (taille, signature du fichier, type MIME), partagés avec
 * app/api/gmb/create-location. Renvoie le message d'erreur, ou null si tout est valide.
 */
export async function validatePhotos(photos: Array<{ label: string; file: File }>): Promise<string | null> {
  for (const { file, label } of photos) {
    if (file.size > MAX_PHOTO_SIZE) {
      return `Photo "${label}" dépasse 1 Mo (${(file.size / 1024 / 1024).toFixed(1)} Mo)`
    }
    // Validate magic bytes (first 4 bytes) — file.type is browser-controlled and spoofable
    const header = Buffer.from(await file.slice(0, 4).arrayBuffer())
    const isJpeg = header[0] === 0xff && header[1] === 0xd8
    const isPng  = header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47
    const isWebp = header.toString('ascii', 0, 4) === 'RIFF'
    if (!isJpeg && !isPng && !isWebp) {
      return `Photo "${label}" : seuls JPEG, PNG et WebP sont acceptés`
    }
    if (!ALLOWED_MIME.has(file.type)) {
      return `Photo "${label}" : type de fichier non autorisé`
    }
  }
  return null
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PUBLIC_ACCESS = new Set<PublicAccess>(['HOURS', 'APPOINTMENT', 'NO'])

function text(formData: FormData, name: string): string {
  const v = formData.get(name)
  return typeof v === 'string' ? v.trim() : ''
}

function parseHours(raw: string): HoursEntry[] | null {
  if (!raw) return []
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value) || value.length > 7) return null
    const ok = value.every(
      (h) => h && typeof h === 'object' && typeof h.day === 'string' && typeof h.open === 'boolean'
        && typeof h.openTime === 'string' && typeof h.closeTime === 'string',
    )
    return ok ? (value as HoursEntry[]) : null
  } catch {
    return null
  }
}

/** Valide le formulaire d'inscription. Les octets des photos sont contrôlés à part par validatePhotos. */
export function parseRegistration(formData: FormData): ParseResult {
  const fail = (error: string): ParseResult => ({ ok: false, error })

  const firstName = text(formData, 'firstName')
  const lastName = text(formData, 'lastName')
  const email = text(formData, 'email').toLowerCase()
  const discipline = text(formData, 'discipline')
  const businessName = text(formData, 'title')
  const phone = text(formData, 'phone')
  const addressLine = text(formData, 'addressLine')
  const postalCode = text(formData, 'postalCode')
  const locality = text(formData, 'locality')
  const regionCode = text(formData, 'regionCode').toUpperCase()

  if (!firstName || !lastName || !businessName || !phone || !addressLine || !postalCode || !locality || !regionCode || !discipline) {
    return fail('Missing required fields')
  }
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return fail('Invalid email')
  if (!/^[A-Z]{2}$/.test(regionCode)) return fail('Invalid country code')

  const publicAccess = text(formData, 'publicAccess') as PublicAccess
  if (!PUBLIC_ACCESS.has(publicAccess)) return fail('Invalid public access')

  if (text(formData, 'termsAccepted') !== 'true') return fail('Terms must be accepted')

  const websiteRaw = text(formData, 'websiteUri')
  if (websiteRaw) {
    try {
      const parsed = new URL(websiteRaw)
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return fail('Invalid website URL')
    } catch {
      return fail('Invalid website URL')
    }
  }

  const hours = parseHours(text(formData, 'hours'))
  if (!hours) return fail('Invalid hours format')

  const photos: PhotoFile[] = []
  for (const { field, key, label } of PHOTO_FIELDS) {
    const f = formData.get(field)
    if (f instanceof File && f.size > 0) photos.push({ key, file: f, label })
  }
  const has = (prefix: string) => photos.some((p) => p.key.startsWith(prefix))
  if (!has('cover') || !has('owner') || !has('interior')) {
    return fail('Main photo, at least one interior photo, and owner photo are required')
  }

  return {
    ok: true,
    data: {
      firstName,
      lastName,
      email,
      language: text(formData, 'language') === 'en' ? 'en' : 'fr',
      discipline,
      businessName,
      businessDescription: text(formData, 'description'),
      addressLine,
      postalCode,
      locality,
      regionCode,
      phone,
      websiteUri: websiteRaw || null,
      hours,
      publicAccess,
      newsletterConsent: text(formData, 'newsletterConsent') === 'true',
      turnstileToken: text(formData, 'turnstileToken') || text(formData, 'cf-turnstile-response'),
    },
    photos,
  }
}
