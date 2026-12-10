import sharp, { type Metadata } from 'sharp'
import { getAccessToken, gmbFetch } from '@/lib/gmb-client'
import { TokenRefreshError } from './token-error'
import type { GoogleLocationCandidate } from './duplicates'
import type { AccountListing } from './map-listings'
import type { GmbLocationPayload, GmbMediaCategory } from './location-payload'

const INFO_API = 'https://mybusinessbusinessinformation.googleapis.com/v1'
const VERIFICATION_API = 'https://mybusinessverifications.googleapis.com/v1'
const ACCOUNTS_API = 'https://mybusinessaccountmanagement.googleapis.com/v1'
const V4_API = 'https://mybusiness.googleapis.com/v4'
const UPLOAD_API = 'https://mybusiness.googleapis.com/upload/v1/media'

// Limites Google pour les photos : JPG/PNG, de 10 Ko à 5 Mo, 250 px minimum de chaque côté
const MIN_PHOTO_BYTES = 10 * 1024
const MAX_PHOTO_BYTES = 5 * 1024 * 1024
const MIN_PHOTO_SIDE = 250

export type PostalAddress = {
  regionCode: string
  languageCode?: string
  postalCode?: string
  locality?: string
  addressLines: string[]
}

export type VerificationOption = {
  verificationMethod: string
  phoneNumber?: string
  emailData?: { domainName?: string; userName?: string }
  addressData?: unknown
}

export type VerifyRequest = {
  method: 'AUTO' | string
  languageCode: string
  phoneNumber?: string
  emailAddress?: string
  mailerContact?: string
}

export class GmbApiError extends Error {
  status: number
  retryable: boolean
  body: string
  /** Échec du jeton OAuth : non réessayable tant que la configuration n'est pas corrigée, mais sans lien avec la demande. */
  auth: boolean

  constructor(message: string, status: number, body: string, retryable = status === 429 || status >= 500, auth = false) {
    super(message)
    this.name = 'GmbApiError'
    this.status = status
    this.body = body
    this.retryable = retryable
    this.auth = auth
  }
}

const isRetryableStatus = (status: number) => status === 429 || status >= 500

/**
 * Erreur levée par gmbFetch/getAccessToken. Un refus définitif du serveur de jetons (invalid_grant...) devient une
 * erreur non réessayable marquée auth (statut 401) ; un 429/5xx du serveur de jetons ou une erreur réseau reste réessayable.
 */
function networkError(err: unknown): GmbApiError {
  if (err instanceof TokenRefreshError && !err.retryable) {
    return new GmbApiError('Google OAuth token refresh failed', 401, '', false, true)
  }
  return new GmbApiError(`Google API network error: ${err instanceof Error ? err.message : String(err)}`, 0, '', true)
}

async function failure(res: Response, what: string): Promise<GmbApiError> {
  const body = await res.text().catch(() => '')
  return new GmbApiError(`Google API ${what} failed (${res.status})`, res.status, body, isRetryableStatus(res.status))
}

function account(): string {
  const id = process.env.GOOGLE_GMB_ACCOUNT_ID
  if (!id) throw new Error('GOOGLE_GMB_ACCOUNT_ID not configured')
  return id.startsWith('accounts/') ? id : `accounts/${id}`
}

async function call<T>(url: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
  let res: Response
  try {
    res = await gmbFetch(url, init, accessToken)
  } catch (err) {
    throw networkError(err)
  }
  if (!res.ok) throw await failure(res, `${init.method ?? 'GET'} ${url.split('?')[0]}`)
  const text = await res.text()
  return (text ? JSON.parse(text) : {}) as T
}

const post = <T>(url: string, body: unknown, accessToken?: string) =>
  call<T>(url, { method: 'POST', body: JSON.stringify(body) }, accessToken)

export async function searchGoogleLocations(title: string, address: PostalAddress): Promise<GoogleLocationCandidate[]> {
  const data = await post<{ googleLocations?: Array<{ location?: GoogleLocationCandidate }> }>(
    `${INFO_API}/googleLocations:search`,
    { location: { title, storefrontAddress: address } },
  )
  return (data.googleLocations ?? []).flatMap((g) => (g.location ? [g.location] : []))
}

/** requestId rend la création idempotente en cas de nouvelle tentative. */
export async function createLocation(payload: GmbLocationPayload, requestId: string): Promise<{ name: string }> {
  const data = await post<{ name: string }>(
    `${INFO_API}/${account()}/locations?requestId=${encodeURIComponent(requestId)}`,
    payload,
  )
  return { name: data.name }
}

export async function getLocationMetadata(locationName: string): Promise<{ mapsUri?: string }> {
  const data = await call<{ metadata?: { mapsUri?: string } }>(`${INFO_API}/${locationName}?readMask=metadata`)
  return { mapsUri: data.metadata?.mapsUri }
}

async function downloadPhoto(url: string): Promise<Buffer> {
  let res: Response
  try {
    res = await fetch(url)
  } catch (err) {
    throw networkError(err)
  }
  if (!res.ok) throw await failure(res, 'photo download')
  return Buffer.from(await res.arrayBuffer())
}

function refused(reason: string): GmbApiError {
  return new GmbApiError(`Photo refused: ${reason}`, 400, reason, false)
}

/**
 * Envoi d'une photo en 3 temps (startUpload, octets, création du média), seul parcours testé en réel.
 * Une photo hors limites ou refusée par Google (4xx) lève une erreur non réessayable.
 */
export async function addMedia(
  locationName: string,
  item: { sourceUrl: string; category: GmbMediaCategory },
): Promise<void> {
  const input = await downloadPhoto(item.sourceUrl)
  let meta: Metadata
  try {
    meta = await sharp(input).metadata()
  } catch {
    throw refused('image illisible')
  }
  if ((meta.width ?? 0) < MIN_PHOTO_SIDE || (meta.height ?? 0) < MIN_PHOTO_SIDE) {
    throw refused(`image trop petite (${meta.width} x ${meta.height} px, minimum ${MIN_PHOTO_SIDE} px)`)
  }
  let bytes: Uint8Array = input
  if (meta.format !== 'jpeg' && meta.format !== 'png') {
    bytes = await sharp(input).rotate().jpeg({ quality: 90 }).toBuffer()
  }
  if (bytes.length < MIN_PHOTO_BYTES || bytes.length > MAX_PHOTO_BYTES) {
    throw refused(`poids hors limites (${bytes.length} octets, entre 10 Ko et 5 Mo)`)
  }
  const contentType = meta.format === 'png' ? 'image/png' : 'image/jpeg'

  const token = await getAccessToken().catch((err) => {
    throw networkError(err)
  })
  const mediaUrl = `${V4_API}/${account()}/${locationName}/media`

  const { resourceName } = await post<{ resourceName: string }>(`${mediaUrl}:startUpload`, {}, token)

  let upload: Response
  try {
    upload = await fetch(`${UPLOAD_API}/${resourceName}?upload_type=media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
      body: new Uint8Array(bytes),
    })
  } catch (err) {
    throw networkError(err)
  }
  if (!upload.ok) throw await failure(upload, 'media upload')

  await post(
    mediaUrl,
    { mediaFormat: 'PHOTO', locationAssociation: { category: item.category }, dataRef: { resourceName } },
    token,
  )
}

export async function fetchVerificationOptions(locationName: string, languageCode: string): Promise<VerificationOption[]> {
  const data = await post<{ options?: VerificationOption[] }>(`${VERIFICATION_API}/${locationName}:fetchVerificationOptions`, {
    languageCode,
  })
  return data.options ?? []
}

export async function verifyLocation(
  locationName: string,
  request: VerifyRequest,
): Promise<{ name: string; state?: string }> {
  const data = await post<{ verification?: { name?: string; state?: string } }>(
    `${VERIFICATION_API}/${locationName}:verify`,
    request,
  )
  return { name: data.verification?.name ?? '', state: data.verification?.state }
}

/** Saisie du code reçu par l'artiste ; verificationName est le nom renvoyé par verifyLocation. Le code n'est jamais journalisé. */
export async function completeVerification(verificationName: string, pin: string): Promise<{ state?: string }> {
  const data = await post<{ verification?: { state?: string } }>(`${VERIFICATION_API}/${verificationName}:complete`, { pin })
  return { state: data.verification?.state }
}

/** Vérifications connues de Google pour la fiche (sert à confirmer un état absent de la réponse de complete). */
export async function listVerifications(locationName: string): Promise<Array<{ name: string; state?: string }>> {
  const data = await call<{ verifications?: Array<{ name: string; state?: string }> }>(`${VERIFICATION_API}/${locationName}/verifications`)
  return data.verifications ?? []
}

export async function hasVoiceOfMerchant(locationName: string): Promise<boolean> {
  const data = await call<{ hasVoiceOfMerchant?: boolean }>(`${VERIFICATION_API}/${locationName}/VoiceOfMerchantState`)
  return data.hasVoiceOfMerchant === true
}

const MAP_READ_MASK = 'name,title,storefrontAddress,latlng,metadata,openInfo,serviceArea,categories,websiteUri,profile'

/** Parcourt toutes les pages d'une liste Google. */
async function listAll<T>(url: string, key: string, params: Record<string, string>): Promise<T[]> {
  const items: T[] = []
  let pageToken = ''
  do {
    const query = new URLSearchParams({ ...params, ...(pageToken && { pageToken }) })
    const data = await call<Record<string, unknown>>(`${url}?${query}`)
    items.push(...((data[key] as T[] | undefined) ?? []))
    pageToken = (data.nextPageToken as string | undefined) ?? ''
  } while (pageToken)
  return items
}

/** Fiches de tous les comptes accessibles : le groupe « IRA » et les fiches hors groupe. */
export async function listAccountListings(): Promise<AccountListing[]> {
  const accounts = await listAll<{ name: string }>(`${ACCOUNTS_API}/accounts`, 'accounts', {})
  const listings = new Map<string, AccountListing>()
  for (const { name: account } of accounts) {
    const found = await listAll<AccountListing>(`${INFO_API}/${account}/locations`, 'locations', { readMask: MAP_READ_MASK, pageSize: '100' })
    for (const listing of found) if (!listings.has(listing.name)) listings.set(listing.name, { ...listing, account })
  }
  return [...listings.values()]
}

export async function getListingPhoto(locationName: string, accountName: string): Promise<string | undefined> {
  const data = await call<{ mediaItems?: Array<{ mediaFormat?: string; googleUrl?: string; locationAssociation?: { category?: string } }> }>(
    `${V4_API}/${accountName}/${locationName}/media`,
  )
  const photos = (data.mediaItems ?? []).filter((m) => m.mediaFormat === 'PHOTO' && m.googleUrl)
  const url = (photos.find((m) => m.locationAssociation?.category === 'COVER') ?? photos[0])?.googleUrl
  // « =s0 » désigne la photo d'origine (plusieurs Mo) ; la carte n'affiche que des vignettes
  return url?.replace(/=s0$/, '=s400')
}
