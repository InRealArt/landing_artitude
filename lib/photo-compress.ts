/**
 * Réduit les photos dans le navigateur avant l'envoi : toutes partent dans une seule requête,
 * et Vercel refuse les corps de plus de 4,5 Mo.
 */

/** Poids maximal d'une photo choisie par l'utilisateur, avant réduction. */
export const MAX_SOURCE_PHOTO_SIZE = 15 * 1024 * 1024
/** Poids maximal d'une photo envoyée (même limite que lib/registration/parse.ts). */
export const MAX_UPLOAD_PHOTO_SIZE = 1024 * 1024
/** Total des photos d'une requête ; la marge restante couvre les champs du formulaire. */
export const TOTAL_PHOTOS_BUDGET = 4_000_000

export type PhotoEncoder = (file: File, maxSide: number, quality: number) => Promise<Blob>

export class PhotoCompressionError extends Error {
  constructor(readonly index: number) {
    super(`Photo ${index} impossible à réduire`)
  }
}

/** Essais successifs [plus grand côté en px, qualité JPEG], du meilleur au plus léger. */
const ATTEMPTS: [number, number][] = [
  [2048, 0.85],
  [1920, 0.8],
  [1600, 0.78],
  [1600, 0.68],
  [1280, 0.7],
  [1024, 0.65],
  [800, 0.6],
]

/** Encodeur du navigateur : redimensionne via un canvas et exporte en JPEG. */
export const encodeWithCanvas: PhotoEncoder = async (file, maxSide, quality) => {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('canvas indisponible')
    context.fillStyle = '#fff' // le JPEG n'a pas de transparence
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('export JPEG impossible'))), 'image/jpeg', quality)
    )
  } finally {
    bitmap.close()
  }
}

async function shrink(file: File, target: number, encode: PhotoEncoder): Promise<File | null> {
  for (const [maxSide, quality] of ATTEMPTS) {
    const blob = await encode(file, maxSide, quality)
    if (blob.size <= target) {
      return new File([blob], file.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' })
    }
  }
  return null
}

/** Renvoie les photos dans le même ordre ; une photo traitée à la fois pour ménager la mémoire des mobiles. */
export async function compressPhotos(files: File[], encode: PhotoEncoder = encodeWithCanvas): Promise<File[]> {
  const target = Math.min(MAX_UPLOAD_PHOTO_SIZE, Math.floor(TOTAL_PHOTOS_BUDGET / Math.max(files.length, 1)))
  const out: File[] = []
  for (const [index, file] of files.entries()) {
    if (file.size <= target) {
      out.push(file)
      continue
    }
    const small = await shrink(file, target, encode).catch(() => null)
    if (!small) throw new PhotoCompressionError(index)
    out.push(small)
  }
  return out
}
