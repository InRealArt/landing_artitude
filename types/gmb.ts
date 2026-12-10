export interface GmbLocation {
  id: string
  title: string
  address: string
  city: string
  lat: number
  lng: number
  websiteUri?: string
  /** Fiche de l'atelier sur Google Maps */
  mapsUrl?: string
  category?: string
  description?: string
  imageUrl?: string
}
