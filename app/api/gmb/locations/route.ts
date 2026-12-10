import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getDictionary, hasLocale } from '@/lib/dictionaries'
import { getGoogleMapListings } from '@/lib/gmb/map-cache'
import { nameKey } from '@/lib/gmb/map-listings'
import type { GmbLocation } from '@/types/gmb'

export type { GmbLocation }

const FALLBACK_BASE = [
  {
    id: 'florence-autelin',
    address: '18 Rue Lafaurie de Monbadon, 33000 Bordeaux',
    city: 'Bordeaux',
    lat: 44.8414,
    lng: -0.5736,
    imageUrl: '/images/ateliers/atelier_florence_autelin.webp',
  },
  {
    id: 'catherine-senechal',
    address: '12 Rue Dupleix, 75015 Paris',
    city: 'Paris',
    lat: 48.8504,
    lng: 2.2989,
    imageUrl: '/images/ateliers/atelier_catrherine_senechal.webp',
  },
  {
    id: 'sandrine-hirson',
    address: '10 Rue william Cliff, 02100 Saint-quentin',
    city: 'Saint-quentin',
    lat: 49.854683  ,
    lng: 3.286795,
    imageUrl: '/images/ateliers/atelier_sandrine_hirson.webp',
  },
  {
    id: 'francois-poulat',
    address: '18 Rue Lafaurie de Monbadon, 33000 Bordeaux',
    city: 'Bordeaux',
    lat: 44.843817,
    lng: -0.579622,
    imageUrl: '/images/ateliers/atelier_francois_poulat.webp',
  },
  {
    id: 'franck-alagna',
    address: '3 bis rue des Aires, 13840 Rogne',
    city: 'Rogne',
    lat: 43.666180,
    lng: 5.348585,
    imageUrl: '/images/ateliers/atelier_franck_alagna.webp',
  },
  {
    id: 'eaudalix',
    address: '24 Quai Eole, 44560 Paimbœuf',
    city: 'Paimbœuf',
    lat: 47.288994,
    lng: -2.037900,
    imageUrl: '/images/ateliers/atelier_eaudalix.webp',
  }

]

async function buildFallback(locale: string): Promise<GmbLocation[]> {
  const dict = await getDictionary(hasLocale(locale) ? locale : 'fr')
  const artists = dict.index.artists as Record<string, { title: string; category: string; description: string }>

  return FALLBACK_BASE.map((base) => {
    const t = artists[base.id]
    return {
      ...base,
      title: t?.title ?? base.id,
      category: t?.category,
      description: t?.description,
    }
  })
}

type RegistrationRow = {
  publicId: string
  businessName: string
  addressLine: string
  postalCode: string
  locality: string
  latitude: unknown
  longitude: unknown
  discipline: string
  businessDescription: string
  websiteUri: string | null
  photoUrls: unknown
  gmbLocationName?: string | null
}

async function buildFromRegistrations(locale: string): Promise<{ locations: GmbLocation[]; googleNames: Set<string> }> {
  const rows = (await prisma.artitudeRegistration.findMany({
    where: { status: 'VERIFIED', latitude: { not: null }, longitude: { not: null } },
    orderBy: { createdAt: 'asc' },
    select: {
      publicId: true,
      businessName: true,
      addressLine: true,
      postalCode: true,
      locality: true,
      latitude: true,
      longitude: true,
      discipline: true,
      businessDescription: true,
      websiteUri: true,
      photoUrls: true,
      gmbLocationName: true,
    },
  })) as RegistrationRow[]

  const dict = await getDictionary(hasLocale(locale) ? locale : 'fr')
  const disciplines = dict.register.disciplines as Array<{ value: string; label: string }>

  const result: GmbLocation[] = []
  for (const row of rows) {
    if (row.latitude == null || row.longitude == null) continue
    const lat = Number(row.latitude)
    const lng = Number(row.longitude)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    const photos = (row.photoUrls ?? {}) as { cover?: string }
    result.push({
      id: `reg-${row.publicId}`,
      title: row.businessName,
      address: `${row.addressLine}, ${row.postalCode} ${row.locality}`,
      city: row.locality,
      lat,
      lng,
      websiteUri: row.websiteUri || undefined,
      category: disciplines.find((d) => d.value === row.discipline)?.label,
      description: row.businessDescription,
      imageUrl: photos.cover || undefined,
    })
  }
  return { locations: result, googleNames: new Set(rows.flatMap((r) => (r.gmbLocationName ? [r.gmbLocationName] : []))) }
}

/** Fiches du compte Google absentes de la démonstration et des inscriptions. Google en panne : aucune. */
async function buildFromGoogle(known: GmbLocation[], knownNames: Set<string>): Promise<GmbLocation[]> {
  try {
    const keys = new Set(known.map((l) => nameKey(l.title)))
    return (await getGoogleMapListings())
      .filter((g) => {
        const key = nameKey(g.location.title)
        if (knownNames.has(g.locationName) || keys.has(key)) return false
        keys.add(key) // un même artiste peut avoir une fiche dans deux comptes
        return true
      })
      .map((g) => g.location)
  } catch (err) {
    console.error('[map] Google listings unavailable:', err instanceof Error ? err.message : 'unknown error')
    return []
  }
}

const CACHE_HEADERS = { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600' }

export async function GET(req: NextRequest) {
  const locale = req.nextUrl.searchParams.get('locale') ?? 'fr'
  const demo = await buildFallback(locale)
  try {
    const verified = await buildFromRegistrations(locale)
    const google = await buildFromGoogle([...demo, ...verified.locations], verified.googleNames)
    const extra = [...verified.locations, ...google]
    return NextResponse.json({
      locations: [...demo, ...extra],
      source: extra.length > 0 ? 'mixed' : 'fallback',
    }, { headers: CACHE_HEADERS })
  } catch {
    return NextResponse.json({ locations: demo, source: 'fallback' }, { headers: CACHE_HEADERS })
  }
}
