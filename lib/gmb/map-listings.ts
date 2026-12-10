/**
 * Fiches du compte Google Business Profile à afficher sur la carte du site.
 * La carte ne montre jamais plus que Google : sans adresse publique, pas de point.
 */
import type { GmbLocation } from '@/types/gmb'

export type AccountListing = {
  name: string
  /** Compte Google qui possède la fiche (nécessaire pour lire ses photos). */
  account?: string
  title?: string
  storefrontAddress?: { addressLines?: string[]; postalCode?: string; locality?: string; regionCode?: string }
  latlng?: { latitude?: number; longitude?: number }
  metadata?: { hasVoiceOfMerchant?: boolean }
  openInfo?: { status?: string }
  serviceArea?: { businessType?: string }
  categories?: { primaryCategory?: { displayName?: string } }
  websiteUri?: string
  profile?: { description?: string }
}

export type MapListing = { locationName: string; location: GmbLocation }
export type SkippedListing = { locationName: string; title: string; reason: string }

type Deps = {
  geocode: (addressLine: string, postalCode: string, locality: string, regionCode: string) => Promise<{ lat: number; lng: number } | null>
  photo: (locationName: string, account: string) => Promise<string | undefined>
  pause: () => Promise<unknown>
}

/** Clé de comparaison d'un nom d'atelier : « Lepage Gil - artiste InRealArt » et « Gil Lepage » sont identiques. */
export function nameKey(title: string): string {
  return title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/artiste\s+inrealart|inrealart|\batelier\b/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .sort()
    .join(' ')
}

function skipReason(listing: AccountListing, excluded: string[]): string | null {
  const title = listing.title ?? ''
  if (excluded.some((e) => e === listing.name || nameKey(e) === nameKey(title))) return 'exclue'
  if (/\btest\b/i.test(title)) return 'fiche de test'
  if (!listing.metadata?.hasVoiceOfMerchant) return 'non vérifiée'
  if (listing.openInfo?.status?.startsWith('CLOSED')) return 'fermée'
  if (listing.serviceArea?.businessType === 'CUSTOMER_LOCATION_ONLY') return 'se déplace chez le client'
  const address = listing.storefrontAddress
  if (!address?.addressLines?.length || !address.locality) return 'adresse masquée'
  return null
}

export async function buildMapListings(
  listings: AccountListing[],
  excluded: string[],
  deps: Deps,
): Promise<{ shown: MapListing[]; skipped: SkippedListing[] }> {
  const shown: MapListing[] = []
  const skipped: SkippedListing[] = []
  let geocoded = 0

  for (const listing of listings) {
    const title = listing.title ?? ''
    const skip = (reason: string) => skipped.push({ locationName: listing.name, title, reason })
    const reason = skipReason(listing, excluded)
    if (reason) {
      skip(reason)
      continue
    }

    const address = listing.storefrontAddress!
    const street = address.addressLines!.join(', ')
    const postalCode = address.postalCode ?? ''
    let point =
      listing.latlng?.latitude != null && listing.latlng.longitude != null
        ? { lat: listing.latlng.latitude, lng: listing.latlng.longitude }
        : null
    if (!point) {
      // Nominatim impose au plus une requête par seconde
      if (geocoded++ > 0) await deps.pause()
      point = await deps.geocode(street, postalCode, address.locality!, address.regionCode ?? 'FR')
    }
    if (!point) {
      skip('adresse introuvable')
      continue
    }

    shown.push({
      locationName: listing.name,
      location: {
        id: 'gmb-' + listing.name.replace('locations/', ''),
        title,
        address: `${street}, ${postalCode} ${address.locality}`,
        city: address.locality!,
        lat: point.lat,
        lng: point.lng,
        websiteUri: listing.websiteUri || undefined,
        category: listing.categories?.primaryCategory?.displayName,
        description: listing.profile?.description,
        imageUrl: await deps.photo(listing.name, listing.account ?? '').catch(() => undefined),
      },
    })
  }
  return { shown, skipped }
}
