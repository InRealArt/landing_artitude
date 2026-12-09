import { afterEach, expect, test, vi } from 'vitest'
import {
  LEGACY_REGISTER_ENDPOINT,
  AUTO_REGISTER_ENDPOINT,
  registerEndpoint,
  shouldLoadTurnstile,
  mapRegisterError,
} from '@/lib/registration/form-gate'
import { listingContactEmail } from '@/lib/registration/config'

afterEach(() => vi.unstubAllEnvs())

const msgs = { generic: 'GENERIC', turnstile: 'TURNSTILE', emailFailed: 'EMAIL' }

test('drapeau désactivé : ancien endpoint, pas de Turnstile', () => {
  expect(registerEndpoint(false)).toBe(LEGACY_REGISTER_ENDPOINT)
  expect(LEGACY_REGISTER_ENDPOINT).toBe('/api/gmb/create-location')
  expect(shouldLoadTurnstile(false, 'site-key')).toBe(false)
})

test('drapeau activé : nouvel endpoint, Turnstile seulement avec une clé de site', () => {
  expect(registerEndpoint(true)).toBe(AUTO_REGISTER_ENDPOINT)
  expect(AUTO_REGISTER_ENDPOINT).toBe('/api/artitude/register')
  expect(shouldLoadTurnstile(true, 'site-key')).toBe(true)
  expect(shouldLoadTurnstile(true, '')).toBe(false)
  expect(shouldLoadTurnstile(true, undefined)).toBe(false)
})

test('mapRegisterError : 403 TURNSTILE_FAILED, 502 EMAIL_FAILED, 400 message serveur, reste générique', () => {
  expect(mapRegisterError(403, { error: 'TURNSTILE_FAILED' }, msgs)).toBe('TURNSTILE')
  expect(mapRegisterError(502, { error: 'EMAIL_FAILED' }, msgs)).toBe('EMAIL')
  expect(mapRegisterError(400, { error: 'Invalid email' }, msgs)).toBe('Invalid email')
  expect(mapRegisterError(404, { error: 'Not found' }, msgs)).toBe('GENERIC')
  expect(mapRegisterError(500, null, msgs)).toBe('GENERIC')
  expect(mapRegisterError(400, {}, msgs)).toBe('GENERIC')
})

test('listingContactEmail : défaut et variable LISTING_CONTACT_EMAIL', () => {
  vi.stubEnv('LISTING_CONTACT_EMAIL', '')
  expect(listingContactEmail()).toBe('teaminrealart@gmail.com')
  vi.stubEnv('LISTING_CONTACT_EMAIL', 'contact@example.org')
  expect(listingContactEmail()).toBe('contact@example.org')
})
