import { expect, test } from 'vitest'
import { isGoogleDuplicate, type GoogleLocationCandidate } from '@/lib/gmb/duplicates'

const c = (title: string, line: string, postalCode: string): GoogleLocationCandidate => ({
  title, storefrontAddress: { addressLines: [line], postalCode },
})

test('doublon', () => {
  const r = { businessName: "L'Atelier Été", addressLine: '18 rue Lafaurie', postalCode: '33000' }
  expect(isGoogleDuplicate(r, c('Atelier ete', '18 Rue Lafaurie', '33000'))).toBe(true)
  expect(isGoogleDuplicate(r, c('Autre artiste', '18 rue Lafaurie', '33000'))).toBe(false)
  expect(isGoogleDuplicate(r, c('Atelier Ete', '20 rue Lafaurie', '33000'))).toBe(false)
  expect(isGoogleDuplicate(r, c('Atelier Ete', '18 rue Lafaurie', '33100'))).toBe(false)
})
