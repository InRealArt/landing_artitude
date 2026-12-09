export const DAILY_CREATION_CAP = 50
export const CONFIRMATION_TTL_DAYS = 7
export const PURGE_AFTER_DAYS = 30
export const RETRY_WINDOW_DAYS = 7
/** Délai maximal entre la demande de vérification Google et la publication de la fiche. */
export const NEVER_VERIFIED_AFTER_DAYS = 60
export const RESEND_MIN_INTERVAL_MINUTES = 10
/** Plafond global d'opérations de vérification par SMS (envois de SMS + codes faux) par demande. */
export const MAX_VERIFICATION_OPERATIONS = 10
/** Un seul rappel si aucun SMS n'a été demandé au bout de ce délai. */
export const VERIFICATION_REMINDER_AFTER_DAYS = 3

export function isAutoCreationEnabled(): boolean {
  return process.env.GMB_AUTO_CREATION_ENABLED === 'true'
}

/** Seule adresse exposée au public (formulaire) pour la restitution / le retrait d'une fiche. */
export function listingContactEmail(): string {
  return process.env.LISTING_CONTACT_EMAIL?.trim() || 'teaminrealart@gmail.com'
}

export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/+$/, '')
}
