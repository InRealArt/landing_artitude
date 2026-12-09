import { S3Client, PutObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3'

const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY
const R2_BUCKET_NAME = process.env.R2_BUCKET_NAME
const R2_PUBLIC_URL = process.env.R2_PUBLIC_URL

if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME || !R2_PUBLIC_URL) {
  throw new Error('Missing R2 environment variables')
}

const r2 = new S3Client({
  region: 'auto',
  endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
  },
})

export async function uploadToR2({
  key,
  body,
  contentType,
}: {
  key: string
  body: Buffer
  contentType: string
}): Promise<string> {
  await r2.send(
    new PutObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  )
  return `${R2_PUBLIC_URL}/${key}`
}

/** Vrai si au moins un objet existe sous le préfixe. Lève en cas d'échec : l'appelant ne doit jamais supposer « libre ». */
export async function r2PrefixExists(prefix: string): Promise<boolean> {
  if (!prefix.trim()) throw new Error('r2PrefixExists: préfixe vide refusé')
  const page = await r2.send(new ListObjectsV2Command({ Bucket: R2_BUCKET_NAME, Prefix: prefix, MaxKeys: 1 }))
  return (page.Contents ?? []).length > 0
}

/**
 * Supprime, sous le préfixe, UNIQUEMENT les objets dont la clé est dans `keys` ET dont LastModified n'est pas
 * postérieur à `notAfter` (un objet sans date est conservé). Un fichier réécrit depuis (autre flux, administrateur)
 * ou absent de la liste n'est jamais touché. Lève si DeleteObjects renvoie des erreurs.
 */
export async function deleteR2Keys(prefix: string, keys: Iterable<string>, notAfter: Date): Promise<void> {
  if (!prefix.trim()) throw new Error('deleteR2Keys: préfixe vide refusé')
  const wanted = new Set(keys)
  let continuationToken: string | undefined
  do {
    const page = await r2.send(
      new ListObjectsV2Command({ Bucket: R2_BUCKET_NAME, Prefix: prefix, ContinuationToken: continuationToken })
    )
    const toDelete = (page.Contents ?? []).flatMap((o) =>
      o.Key && wanted.has(o.Key) && o.LastModified && o.LastModified.getTime() <= notAfter.getTime() ? [{ Key: o.Key }] : []
    )
    if (toDelete.length > 0) {
      const result = await r2.send(new DeleteObjectsCommand({ Bucket: R2_BUCKET_NAME, Delete: { Objects: toDelete, Quiet: true } }))
      if (result?.Errors && result.Errors.length > 0) {
        throw new Error(`deleteR2Keys: ${result.Errors.length} objet(s) non supprimé(s)`)
      }
    }
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
  } while (continuationToken)
}

/** Supprime tous les objets dont la clé commence par le préfixe (ex. `ARTITUDE/Nom/`). */
export async function deleteR2Prefix(prefix: string): Promise<void> {
  if (!prefix.trim()) throw new Error('deleteR2Prefix: préfixe vide refusé')
  let continuationToken: string | undefined
  do {
    const page = await r2.send(
      new ListObjectsV2Command({ Bucket: R2_BUCKET_NAME, Prefix: prefix, ContinuationToken: continuationToken })
    )
    const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []))
    if (keys.length > 0) {
      // Quiet: seules les erreurs sont renvoyées ; elles ne doivent jamais passer inaperçues (purge RGPD).
      const result = await r2.send(new DeleteObjectsCommand({ Bucket: R2_BUCKET_NAME, Delete: { Objects: keys, Quiet: true } }))
      if (result?.Errors && result.Errors.length > 0) {
        throw new Error(`deleteR2Prefix: ${result.Errors.length} objet(s) non supprimé(s)`)
      }
    }
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
  } while (continuationToken)
}
