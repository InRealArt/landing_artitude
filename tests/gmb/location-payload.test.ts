import { expect, test } from 'vitest'
import { buildLocationPayload, buildMediaItems, type RegistrationForGmb } from '@/lib/gmb/location-payload'

function reg(o: Partial<RegistrationForGmb> = {}): RegistrationForGmb {
  return {
    id: 42, businessName: 'Atelier X', businessDescription: 'Peintre', language: 'fr',
    addressLine: '18 rue X', postalCode: '33000', locality: 'Bordeaux', regionCode: 'FR',
    phone: '06 12 34 56 78', websiteUri: 'https://x.test', publicAccess: 'HOURS',
    hours: [{ day: 'MONDAY', open: true, openTime: '09:00', closeTime: '18:00' }],
    ...o,
  }
}

test('payload', () => {
  const p = buildLocationPayload(reg({ phone: '06 12 34 56 78', regionCode: 'FR' }))
  expect(p.categories.primaryCategory.name).toBe('categories/gcid:art_studio')
  expect(p.phoneNumbers.primaryPhone).toBe('+33 6 12 34 56 78')
  expect(p.storefrontAddress).toMatchObject({ regionCode: 'FR', languageCode: 'fr', addressLines: ['18 rue X'], postalCode: '33000', locality: 'Bordeaux' })
  expect(p.storeCode).toBe('artitude-42')
})
test('téléphone invalide gardé tel quel', () => {
  expect(buildLocationPayload(reg({ phone: 'abc' })).phoneNumbers.primaryPhone).toBe('abc')
})
test('horaires', () => {
  const p = buildLocationPayload(reg({ hours: [
    { day: 'MONDAY', open: true, openTime: '09:30', closeTime: '18:00' },
    { day: 'TUESDAY', open: false, openTime: '09:00', closeTime: '18:00' },
  ] }))
  expect(p.regularHours?.periods).toEqual([
    { openDay: 'MONDAY', openTime: { hours: 9, minutes: 30 }, closeDay: 'MONDAY', closeTime: { hours: 18, minutes: 0 } },
  ])
})
test('tous fermés', () => {
  expect(buildLocationPayload(reg({ hours: [] })).regularHours).toBeUndefined()
})
test("sur rendez-vous: pas d'horaires", () => {
  expect(buildLocationPayload(reg({ publicAccess: 'APPOINTMENT' })).regularHours).toBeUndefined()
})
test('description vide: pas de profile', () => {
  expect('profile' in buildLocationPayload(reg({ businessDescription: '' }))).toBe(false)
})
test('site absent', () => {
  expect('websiteUri' in buildLocationPayload(reg({ websiteUri: null }))).toBe(false)
})
test('photos', () => {
  expect(buildMediaItems({ cover: 'c', exterior: ['e'], interior: ['i'], owner: 'o', artworks: ['a'] })).toEqual([
    { sourceUrl: 'c', category: 'COVER' }, { sourceUrl: 'e', category: 'EXTERIOR' },
    { sourceUrl: 'i', category: 'INTERIOR' }, { sourceUrl: 'o', category: 'TEAMS' },
    { sourceUrl: 'a', category: 'ADDITIONAL' },
  ])
})
