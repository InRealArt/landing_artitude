import { unstable_cache } from 'next/cache'
import { geocode } from '@/lib/geocode'
import { getListingPhoto, listAccountListings } from './api'
import { MAP_EXCLUSIONS } from './map-exclusions'
import { buildMapListings } from './map-listings'

const REVALIDATE_SECONDS = 6 * 60 * 60

export const loadMapListings = async () =>
  buildMapListings(await listAccountListings(), MAP_EXCLUSIONS, {
    geocode,
    photo: getListingPhoto,
    pause: () => new Promise((resolve) => setTimeout(resolve, 1100)),
  })

/** Google n'est interrogé qu'une fois toutes les 6 h ; un échec n'est pas mis en cache. */
export const getGoogleMapListings = unstable_cache(async () => (await loadMapListings()).shown, ['gmb-map-listings-v2'], {
  revalidate: REVALIDATE_SECONDS,
})
