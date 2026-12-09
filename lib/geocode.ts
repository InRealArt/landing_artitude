/** Géocodage Nominatim (même logique que app/api/gmb/create-location). Renvoie null en cas d'échec. */
export async function geocode(addressLine: string, postalCode: string, locality: string, regionCode: string): Promise<{ lat: number; lng: number } | null> {
  const q = encodeURIComponent(`${addressLine}, ${postalCode} ${locality}, ${regionCode}`)
  const url = `https://nominatim.openstreetmap.org/search?q=${q}&format=json&limit=1`
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Artitude/1.0 (teaminrealart@gmail.com)' },
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    const data = (await res.json()) as Array<{ lat: string; lon: string }>
    if (!data.length) return null
    return { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) }
  } catch {
    return null
  }
}
