import { generateGmbExcel } from '@/lib/gmb-excel'
import { escapeHtml } from '@/lib/html'
import en from '@/dictionaries/en.json'
import fr from '@/dictionaries/fr.json'
import type { PhotoUrls } from '@/lib/gmb/location-payload'
import { CONFIRMATION_TTL_DAYS, siteUrl } from './config'

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email'
const DEFAULT_SENDER = 'events@inrealart.com'
const DEFAULT_TEAM_EMAIL = 'teaminrealart@gmail.com'

export type AlertKind =
  | 'PERSISTENT_FAILURE'
  | 'GOOGLE_DUPLICATE'
  | 'NAME_MATCH'
  | 'CLOSED_TO_PUBLIC'
  | 'NO_VERIFICATION_METHOD'
  | 'DAILY_CAP'
  | 'NEVER_VERIFIED'
  | 'PHOTO_REJECTED'
  | 'GOOGLE_REJECTED'
  | 'GOOGLE_AUTH'
  | 'R2_PURGE_SKIPPED'
  | 'VERIFICATION_ATTEMPTS_EXCEEDED'

/** Champs de l'inscription (ArtitudeRegistration) utilisés par les e-mails. */
export type RegistrationForNotify = {
  id: number
  firstName: string
  lastName: string
  contactEmail: string
  language: string
  businessName: string
  addressLine: string
  postalCode: string
  locality: string
  regionCode: string
  phone: string
  websiteUri: string | null
  hours: unknown
  latitude?: { toString(): string } | number | null
  longitude?: { toString(): string } | number | null
  photoUrls: unknown
}

const ALERT_LABELS: Record<AlertKind, string> = {
  PERSISTENT_FAILURE: 'Échec persistant de la création de la fiche Google',
  GOOGLE_DUPLICATE: 'Fiche déjà présente sur Google (doublon)',
  NAME_MATCH: 'Nom proche d’une fiche existante',
  CLOSED_TO_PUBLIC: 'Atelier fermé au public',
  NO_VERIFICATION_METHOD: 'Aucune méthode de vérification proposée par Google',
  DAILY_CAP: 'Plafond quotidien de créations atteint',
  NEVER_VERIFIED: 'Fiche jamais vérifiée ni publiée',
  PHOTO_REJECTED: 'Photo refusée par Google',
  GOOGLE_REJECTED: 'Fiche refusée par Google',
  R2_PURGE_SKIPPED: 'Purge R2 ignorée : dossier de photos partagé avec une autre inscription',
  VERIFICATION_ATTEMPTS_EXCEEDED: 'Vérification par SMS : trop de tentatives (envois ou codes faux)',
  GOOGLE_AUTH: 'Authentification Google refusée (jeton OAuth) : aucune fiche ne peut être créée',
}

const dictionaries = { fr: fr.registration.emails, en: en.registration.emails }
type Texts = typeof dictionaries.fr

function textsFor(language: string): { lang: 'fr' | 'en'; t: Texts } {
  const lang = language === 'en' ? 'en' : 'fr'
  return { lang, t: dictionaries[lang] }
}

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => escapeHtml(String(values[key] ?? '')))
}

async function sendBrevo(payload: Record<string, unknown>): Promise<void> {
  const apiKey = process.env.BREVO_API_KEY
  if (!apiKey) throw new Error('BREVO_API_KEY not configured')
  const res = await fetch(BREVO_API_URL, {
    method: 'POST',
    headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ sender: { name: 'Artitude', email: process.env.BREVO_SENDER_EMAIL || DEFAULT_SENDER }, ...payload }),
  })
  if (!res.ok) throw new Error(`Brevo email failed (${res.status}): ${await res.text().catch(() => '')}`)
}

/** Identifiant d'un modèle Brevo (entier strictement positif) ; absent ou invalide : e-mail HTML en ligne. */
function templateIdFor(name: string): number | undefined {
  const raw = process.env[name]?.trim()
  if (!raw || !/^[1-9]\d{0,9}$/.test(raw)) return undefined
  return Number(raw)
}

/** Envoi via un modèle Brevo : l'objet vient du modèle, les paramètres sont des chaînes brutes (échappées par {{ params.X }}). */
function toArtistTemplate(reg: RegistrationForNotify, templateId: number, params: Record<string, string>) {
  return {
    to: [{ email: reg.contactEmail, name: `${reg.firstName} ${reg.lastName}` }],
    templateId,
    params,
  }
}

function toArtist(reg: RegistrationForNotify, subject: string, paragraphs: string[]) {
  return {
    to: [{ email: reg.contactEmail, name: `${reg.firstName} ${reg.lastName}` }],
    subject,
    htmlContent: paragraphs.join('\n'),
  }
}

export async function sendConfirmationEmail(reg: RegistrationForNotify, token: string): Promise<void> {
  const base = siteUrl()
  if (!base) throw new Error('NEXT_PUBLIC_SITE_URL not configured: cannot build the confirmation link')
  const { lang, t } = textsFor(reg.language)
  const link = `${base}/${lang}/inscription/confirmer?token=${encodeURIComponent(token)}`
  const templateId = templateIdFor(`BREVO_TEMPLATE_ARTITUDE_CONFIRMATION_${lang.toUpperCase()}`)
  if (templateId) {
    await sendBrevo(
      toArtistTemplate(reg, templateId, {
        FIRST_NAME: reg.firstName,
        BUSINESS_NAME: reg.businessName,
        CONFIRM_URL: link,
        DAYS: String(CONFIRMATION_TTL_DAYS),
        CONTACT_EMAIL: process.env.LISTING_CONTACT_EMAIL || DEFAULT_TEAM_EMAIL,
      }),
    )
    return
  }
  const v = { firstName: reg.firstName, businessName: reg.businessName, days: CONFIRMATION_TTL_DAYS }
  await sendBrevo(
    toArtist(reg, t.confirmation.subject, [
      `<p>${fill(t.confirmation.greeting, v)}</p>`,
      `<p>${fill(t.confirmation.intro, v)}</p>`,
      `<p><a href="${escapeHtml(link)}">${escapeHtml(t.confirmation.button)}</a></p>`,
      `<p>${escapeHtml(link)}</p>`,
      `<p>${fill(t.confirmation.expiry, v)}</p>`,
      `<p>${escapeHtml(t.confirmation.ignore)}</p>`,
      `<p>${escapeHtml(t.confirmation.signature)}</p>`,
    ]),
  )
}

/** Lien vers la page où l'artiste demande puis saisit le code SMS de Google. */
export async function sendVerificationRequestEmail(reg: RegistrationForNotify, token: string): Promise<void> {
  const base = siteUrl()
  if (!base) throw new Error('NEXT_PUBLIC_SITE_URL not configured: cannot build the verification link')
  const { lang, t } = textsFor(reg.language)
  const link = `${base}/${lang}/inscription/verification?token=${encodeURIComponent(token)}`
  const contactEmail = process.env.LISTING_CONTACT_EMAIL || DEFAULT_TEAM_EMAIL
  const templateId = templateIdFor(`BREVO_TEMPLATE_ARTITUDE_VERIFICATION_${lang.toUpperCase()}`)
  if (templateId) {
    await sendBrevo(
      toArtistTemplate(reg, templateId, {
        FIRST_NAME: reg.firstName,
        BUSINESS_NAME: reg.businessName,
        VERIFY_URL: link,
        CONTACT_EMAIL: contactEmail,
      }),
    )
    return
  }
  const v = { firstName: reg.firstName, businessName: reg.businessName }
  await sendBrevo(
    toArtist(reg, t.verificationRequest.subject, [
      `<p>${fill(t.verificationRequest.greeting, v)}</p>`,
      `<p>${fill(t.verificationRequest.intro, v)}</p>`,
      `<p><a href="${escapeHtml(link)}">${escapeHtml(t.verificationRequest.button)}</a></p>`,
      `<p>${escapeHtml(link)}</p>`,
      `<p>${escapeHtml(t.verificationRequest.ignore)}</p>`,
      `<p>${escapeHtml(t.verificationRequest.signature)}</p>`,
    ]),
  )
}

export async function sendVerifiedEmail(reg: RegistrationForNotify, mapsUri: string): Promise<void> {
  const { lang, t } = textsFor(reg.language)
  const v = {
    firstName: reg.firstName,
    businessName: reg.businessName,
    contactEmail: process.env.LISTING_CONTACT_EMAIL || DEFAULT_TEAM_EMAIL,
  }
  const templateId = templateIdFor(`BREVO_TEMPLATE_ARTITUDE_VERIFIED_${lang.toUpperCase()}`)
  if (templateId) {
    await sendBrevo(
      toArtistTemplate(reg, templateId, {
        FIRST_NAME: v.firstName,
        BUSINESS_NAME: v.businessName,
        MAPS_URL: mapsUri,
        CONTACT_EMAIL: v.contactEmail,
      }),
    )
    return
  }
  await sendBrevo(
    toArtist(reg, t.verified.subject, [
      `<p>${fill(t.verified.greeting, v)}</p>`,
      `<p>${fill(t.verified.intro, v)}</p>`,
      `<p><a href="${escapeHtml(mapsUri)}">${escapeHtml(t.verified.link)}</a></p>`,
      `<p>${fill(t.verified.contact, v)}</p>`,
      `<p>${escapeHtml(t.verified.signature)}</p>`,
    ]),
  )
}

export async function sendPendingReviewEmail(reg: RegistrationForNotify): Promise<void> {
  const { t } = textsFor(reg.language)
  const v = { firstName: reg.firstName, businessName: reg.businessName }
  await sendBrevo(
    toArtist(reg, t.pendingReview.subject, [
      `<p>${fill(t.pendingReview.greeting, v)}</p>`,
      `<p>${fill(t.pendingReview.intro, v)}</p>`,
      `<p>${escapeHtml(t.pendingReview.next)}</p>`,
      `<p>${escapeHtml(t.pendingReview.signature)}</p>`,
    ]),
  )
}

const toNumber = (v: RegistrationForNotify['latitude']) => (v == null ? undefined : Number(v.toString()))

async function buildExcel(reg: RegistrationForNotify): Promise<Buffer> {
  const photos = (reg.photoUrls ?? {}) as Partial<PhotoUrls>
  const others = [...(photos.exterior ?? []), ...(photos.interior ?? []), photos.owner, ...(photos.artworks ?? [])]
  return generateGmbExcel({
    storeCode: `artitude-${reg.id}`,
    businessName: reg.businessName,
    addressLine: reg.addressLine,
    locality: reg.locality,
    regionCode: reg.regionCode,
    postalCode: reg.postalCode,
    phone: reg.phone,
    websiteUri: reg.websiteUri ?? undefined,
    hours: Array.isArray(reg.hours) ? (reg.hours as never) : [],
    latitude: toNumber(reg.latitude),
    longitude: toNumber(reg.longitude),
    photoCoverUrl: photos.cover ?? '',
    photoOtherUrls: others.filter(Boolean).join(','),
  })
}

/** Alerte interne avec l'Excel d'import manuel Google Business Profile en pièce jointe. */
export async function alertTeam(kind: AlertKind, reg: RegistrationForNotify, detail?: string): Promise<void> {
  let excel: Buffer | null = null
  try {
    excel = await buildExcel(reg)
  } catch (err) {
    // L'alerte prime sur la pièce jointe (ex. modèle Excel absent du bundle) ; jamais de message d'erreur dans les journaux.
    console.error('[registration] alert excel generation failed:', err instanceof Error ? err.name : 'unknown error')
  }
  const recipient = process.env.ALERT_RECIPIENT_EMAIL || DEFAULT_TEAM_EMAIL
  const fullName = `${reg.firstName} ${reg.lastName}`
  await sendBrevo({
    to: [{ email: recipient, name: 'Team InRealArt' }],
    subject: `[ ARTITUDE - ${kind} ] ${fullName} (#${reg.id})`,
    htmlContent: [
      `<p><strong>${escapeHtml(ALERT_LABELS[kind])}</strong></p>`,
      '<ul>',
      `  <li><strong>Inscription :</strong> #${reg.id}</li>`,
      `  <li><strong>Artiste :</strong> ${escapeHtml(fullName)} (${escapeHtml(reg.contactEmail)})</li>`,
      `  <li><strong>Atelier :</strong> ${escapeHtml(reg.businessName)}</li>`,
      `  <li><strong>Adresse :</strong> ${escapeHtml(reg.addressLine)}, ${escapeHtml(reg.postalCode)} ${escapeHtml(reg.locality)}</li>`,
      `  <li><strong>Téléphone :</strong> ${escapeHtml(reg.phone)}</li>`,
      '</ul>',
      detail ? `<p><strong>Détail :</strong><br/>${escapeHtml(detail).replace(/\n/g, '<br/>')}</p>` : '',
      excel
        ? "<p>L'Excel d'import Google Business Profile est joint pour une création manuelle.</p>"
        : "<p>Le fichier Excel d'import n'a pas pu être généré : il est à reconstituer manuellement.</p>",
    ].join('\n'),
    ...(excel ? { attachment: [{ content: excel.toString('base64'), name: `gmb-import-artitude-${reg.id}.xlsx` }] } : {}),
  })
}
