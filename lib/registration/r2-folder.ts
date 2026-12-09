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

/** Retire "/", "\\" et les caractères de contrôle, réduit les espaces. Peut renvoyer une chaîne vide. */
export function sanitizeFolderName(name: string): string {
  return name
    .replace(/[/\\\p{Cc}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export const photoPrefix = (folder: string) => `ARTITUDE/${folder}/`
export const artistPrefix = (folder: string) => `artists/${folder}/`

/**
 * Choisit un dossier dont AUCUN des deux préfixes (ARTITUDE/<d>/ et artists/<d>/) ne contient déjà d'objet :
 * nom seul, puis "<nom> (<4 premiers caractères du publicId>)", puis "(<8 premiers>)".
 *
 * Invariant dont dépendent le nettoyage de submit.ts et la purge de sweep.ts : le dossier renvoyé était vide
 * à sa création, il n'appartient donc qu'à cette demande et peut être supprimé sans toucher à un autre artiste.
 * Si le dernier candidat existe aussi (collision d'ID improbable), on lève plutôt que d'écraser.
 */
export async function chooseR2Folder(
  publicId: string,
  firstName: string,
  lastName: string,
  prefixExists: (prefix: string) => Promise<boolean>,
): Promise<string> {
  const base = sanitizeFolderName(toTitleCase(`${firstName} ${lastName}`)) || publicId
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
