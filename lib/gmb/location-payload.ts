import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js'

export type PublicAccess = 'HOURS' | 'APPOINTMENT' | 'NO'
export type GmbMediaCategory = 'COVER' | 'EXTERIOR' | 'INTERIOR' | 'TEAMS' | 'ADDITIONAL'

export type PhotoUrls = {
  cover: string
  exterior: string[]
  interior: string[]
  owner: string
  artworks: string[]
  /** Dossier R2 choisi à la soumission (ignoré par buildMediaItems ; sert au nettoyage et à la purge). */
  r2Folder?: string
}

export type RegistrationForGmb = {
  id: number
  businessName: string
  businessDescription: string
  language: string
  addressLine: string
  postalCode: string
  locality: string
  regionCode: string
  phone: string
  websiteUri: string | null
  publicAccess: PublicAccess
  hours: Array<{ day: string; open: boolean; openTime: string; closeTime: string }>
}

type TimeOfDay = { hours: number; minutes: number }

export type GmbLocationPayload = {
  title: string
  languageCode: string
  storeCode: string
  storefrontAddress: {
    regionCode: string
    languageCode: string
    postalCode: string
    locality: string
    addressLines: string[]
  }
  phoneNumbers: { primaryPhone: string }
  categories: { primaryCategory: { name: string } }
  websiteUri?: string
  profile?: { description: string }
  regularHours?: {
    periods: Array<{ openDay: string; openTime: TimeOfDay; closeDay: string; closeTime: TimeOfDay }>
  }
}

const PRIMARY_CATEGORY = 'categories/gcid:art_studio'

function parseTime(value: string): TimeOfDay {
  const [h, m] = value.split(':')
  return { hours: Number(h), minutes: Number(m ?? 0) }
}

function formatPhone(phone: string, regionCode: string): string {
  const parsed = parsePhoneNumberFromString(phone, regionCode as CountryCode)
  return parsed?.isValid() ? parsed.formatInternational() : phone
}

export function buildLocationPayload(reg: RegistrationForGmb): GmbLocationPayload {
  const payload: GmbLocationPayload = {
    title: reg.businessName,
    languageCode: reg.language,
    storeCode: `artitude-${reg.id}`,
    storefrontAddress: {
      regionCode: reg.regionCode,
      languageCode: reg.language,
      postalCode: reg.postalCode,
      locality: reg.locality,
      addressLines: [reg.addressLine],
    },
    phoneNumbers: { primaryPhone: formatPhone(reg.phone, reg.regionCode) },
    categories: { primaryCategory: { name: PRIMARY_CATEGORY } },
  }
  if (reg.websiteUri) payload.websiteUri = reg.websiteUri
  if (reg.businessDescription.trim()) payload.profile = { description: reg.businessDescription }
  if (reg.publicAccess !== 'APPOINTMENT') {
    const periods = reg.hours
      .filter((h) => h.open)
      .map((h) => ({
        openDay: h.day,
        openTime: parseTime(h.openTime),
        closeDay: h.day,
        closeTime: parseTime(h.closeTime),
      }))
    if (periods.length > 0) payload.regularHours = { periods }
  }
  return payload
}

export function buildMediaItems(photoUrls: PhotoUrls): Array<{ sourceUrl: string; category: GmbMediaCategory }> {
  const items = (urls: string[], category: GmbMediaCategory) => urls.map((sourceUrl) => ({ sourceUrl, category }))
  return [
    ...items([photoUrls.cover], 'COVER'),
    ...items(photoUrls.exterior, 'EXTERIOR'),
    ...items(photoUrls.interior, 'INTERIOR'),
    ...items([photoUrls.owner], 'TEAMS'),
    ...items(photoUrls.artworks, 'ADDITIONAL'),
  ]
}
