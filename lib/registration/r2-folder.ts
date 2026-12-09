/**
 * Dossier R2 des photos d'une demande, avec la convention historique de /api/gmb/create-location :
 *   ARTITUDE/<Dossier>/<cover/main|exterior/1|...>.<ext>   et   artists/<Dossier>/<Dossier>.webp
 * où <Dossier> est le nom complet en casse titre.
 *
 * toTitleCase est une copie volontaire de celle de la route historique (qui ne doit pas changer) :
 * même nom => même dossier. Les accents sont conservés.
 */

export function toTitleCase(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')
    .replace(/[^\p{L}\p{N} -]/gu, '')
}

/** Garde-fou : retire "/", "\\" et les caractères de contrôle, sans toucher aux espaces (parité avec le dossier historique). */
export function sanitizeFolderName(name: string): string {
  return name.replace(/[/\\\p{Cc}]/gu, '')
}

export const photoPrefix = (folder: string) => `ARTITUDE/${folder}/`
export const artistPrefix = (folder: string) => `artists/${folder}/`

/**
 * Choisit un dossier dont AUCUN des deux préfixes (ARTITUDE/<d>/ et artists/<d>/) ne contient déjà d'objet :
 * nom seul, puis "<nom> (<4 premiers caractères du publicId>)", puis "(<8 premiers>)".
 *
 * Le dossier renvoyé était vide à sa création : le nettoyage immédiat de submit.ts peut le vider sans risque.
 * La purge différée de sweep.ts, elle, ne repose PAS sur cet invariant (le dossier a pu être réutilisé depuis) :
 * elle ne supprime que les fichiers enregistrés et non modifiés (deleteR2Keys).
 * Si le dernier candidat existe aussi (collision d'ID improbable), on lève plutôt que d'écraser.
 */
export async function chooseR2Folder(
  publicId: string,
  firstName: string,
  lastName: string,
  prefixExists: (prefix: string) => Promise<boolean>,
): Promise<string> {
  // Sortie de toTitleCase telle quelle (mêmes espaces que la route historique) ; publicId seulement si rien n'en reste.
  const named = sanitizeFolderName(toTitleCase(`${firstName} ${lastName}`))
  const base = named.trim() ? named : publicId
  const candidates = [base, `${base} (${publicId.slice(0, 4)})`, `${base} (${publicId.slice(0, 8)})`]
  for (const folder of candidates) {
    if (!(await prefixExists(photoPrefix(folder))) && !(await prefixExists(artistPrefix(folder)))) return folder
  }
  throw new Error('chooseR2Folder: aucun dossier R2 libre')
}

/** Dossier R2 mémorisé dans la colonne JSON photoUrls (clé `r2Folder`), ou undefined pour les anciennes lignes. */
export function r2FolderOf(photoUrls: unknown): string | undefined {
  const v = (photoUrls as { r2Folder?: unknown } | null | undefined)?.r2Folder
  return typeof v === 'string' && v.trim() ? v : undefined
}

const PURGE_MARGIN_MS = 10 * 60_000

/** Date limite de modification des fichiers purgeables : création de la demande + marge (les envois précèdent la ligne). */
export function purgeNotAfter(createdAt: Date): Date {
  return new Date(createdAt.getTime() + PURGE_MARGIN_MS)
}

function keyFromUrl(url: string): string[] {
  const base = process.env.R2_PUBLIC_URL?.replace(/\/+$/, '')
  let raw: string | null = null
  if (base && url.startsWith(base + '/')) raw = url.slice(base.length + 1)
  else {
    try {
      raw = new URL(url).pathname.replace(/^\//, '')
    } catch {
      return []
    }
  }
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    // clé brute seulement
  }
  return decoded === raw ? [raw] : [raw, decoded]
}

/** Clés R2 enregistrées pour la demande : toutes les URL de photoUrls et artistImageUrl (brutes et décodées). */
export function recordedR2Keys(photoUrls: unknown, artistImageUrl?: string | null): Set<string> {
  const p = (photoUrls ?? {}) as Record<string, unknown>
  const urls: unknown[] = [p.cover, p.owner, artistImageUrl, ...[p.exterior, p.interior, p.artworks].flatMap((a) => (Array.isArray(a) ? a : []))]
  return new Set(urls.flatMap((u) => (typeof u === 'string' && u ? keyFromUrl(u) : [])))
}
