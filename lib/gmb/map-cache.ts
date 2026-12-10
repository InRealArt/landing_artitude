import { unstable_cache } from 'next/cache'
import { geocode } from '@/lib/geocode'
import { getListingPhoto, listAccountListings } from './api'
import { MAP_EXCLUSIONS } from './map-exclusions'
import { buildMapListings } from './map-listings'

const SIX_HOURS = 6 * 60 * 60
const THIRTY_DAYS = 30 * 24 * 60 * 60

/** Nominatim impose au plus une requête par seconde. */
async function geocodeSlowly(...address: Parameters<typeof geocode>) {
  await new Promise((resolve) => setTimeout(resolve, 1100))
  return geocode(...address)
}

// Chaque donnée a son propre cache (jamais imbriqués). Un échec n'est pas mémorisé.
const cachedListings = unstable_cache(listAccountListings, ['gmb-listings-v1'], { revalidate: SIX_HOURS })
const cachedPhoto = unstable_cache(getListingPhoto, ['gmb-photo-v1'], { revalidate: SIX_HOURS })
const cachedPoint = unstable_cache(
  async (...address: Parameters<typeof geocode>) => {
    const point = await geocodeSlowly(...address)
    if (!point) throw new Error('adresse non localisée')
    return point
  },
  ['gmb-geocode-v1'],
  { revalidate: THIRTY_DAYS },
)

/** Google n'est interrogé que toutes les 6 h ; une adresse localisée reste mémorisée 30 jours. */
export async function getGoogleMapListings() {
  const { shown } = await buildMapListings(await cachedListings(), MAP_EXCLUSIONS, {
    geocode: (...address) => cachedPoint(...address).catch(() => null),
    photo: cachedPhoto,
  })
  return shown
}

/** Même résultat sans cache, pour `pnpm map:preview` (hors de Next). */
export const loadMapListings = async () =>
  buildMapListings(await listAccountListings(), MAP_EXCLUSIONS, { geocode: geocodeSlowly, photo: getListingPhoto })
