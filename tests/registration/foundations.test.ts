import { describe, expect, test, vi } from 'vitest'
import {
  CONFIRMATION_TTL_DAYS, DAILY_CREATION_CAP, PURGE_AFTER_DAYS, RESEND_MIN_INTERVAL_MINUTES,
  RETRY_WINDOW_DAYS, isAutoCreationEnabled, siteUrl,
} from '@/lib/registration/config'
import { canTransition } from '@/lib/registration/status'
import { createToken, hashToken } from '@/lib/registration/tokens'

test('transitions', () => {
  expect(canTransition('PENDING_CONFIRMATION', 'CONFIRMED')).toBe(true)
  expect(canTransition('PENDING_CONFIRMATION', 'VERIFIED')).toBe(false)
  expect(canTransition('NEEDS_REVIEW', 'CONFIRMED')).toBe(true)
  expect(canTransition('CONFIRMED', 'VERIFICATION_IN_PROGRESS')).toBe(true)
  expect(canTransition('VERIFICATION_IN_PROGRESS', 'VERIFIED')).toBe(true)
  expect(canTransition('VERIFICATION_IN_PROGRESS', 'NEEDS_REVIEW')).toBe(true)
  expect(canTransition('NEEDS_REVIEW', 'VERIFIED')).toBe(true)
  expect(canTransition('VERIFIED', 'CONFIRMED')).toBe(false)
  expect(canTransition('REJECTED', 'CONFIRMED')).toBe(false)
})

test('token', () => {
  const { token, hash } = createToken()
  expect(Buffer.from(token, 'base64url')).toHaveLength(32)
  expect(hashToken(token)).toBe(hash)
  expect(hash).toMatch(/^[0-9a-f]{64}$/)
  expect(hash).not.toContain(token)
})

describe('config', () => {
  test('constantes', () => {
    expect([DAILY_CREATION_CAP, CONFIRMATION_TTL_DAYS, PURGE_AFTER_DAYS, RETRY_WINDOW_DAYS, RESEND_MIN_INTERVAL_MINUTES])
      .toEqual([50, 7, 30, 7, 10])
  })
  test('isAutoCreationEnabled', () => {
    vi.stubEnv('GMB_AUTO_CREATION_ENABLED', 'true')
    expect(isAutoCreationEnabled()).toBe(true)
    vi.stubEnv('GMB_AUTO_CREATION_ENABLED', '1')
    expect(isAutoCreationEnabled()).toBe(false)
    vi.unstubAllEnvs()
  })
  test('siteUrl sans slash final', () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://artitude.test//')
    expect(siteUrl()).toBe('https://artitude.test')
    vi.unstubAllEnvs()
  })
})
