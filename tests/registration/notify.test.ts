import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/lib/gmb-excel', () => ({ generateGmbExcel: vi.fn(async () => Buffer.from('xlsx')) }))

import {
  alertTeam, sendConfirmationEmail, sendPendingReviewEmail, sendVerificationRequestEmail, sendVerifiedEmail, type AlertKind,
} from '@/lib/registration/notify'

const fetchMock = vi.fn()
const lastBody = () => JSON.parse(fetchMock.mock.calls.at(-1)![1].body)

const reg = (over: Record<string, unknown> = {}) => ({
  id: 12,
  publicId: 'pub-1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  contactEmail: 'ada@example.com',
  language: 'fr',
  businessName: 'Atelier <b>Ada</b>',
  businessDescription: '',
  addressLine: '1 rue X',
  postalCode: '75001',
  locality: 'Paris',
  regionCode: 'FR',
  phone: '+33102030405',
  websiteUri: null,
  publicAccess: 'HOURS',
  hours: [{ day: 'MONDAY', open: true, openTime: '09:00', closeTime: '18:00' }],
  latitude: null,
  longitude: null,
  photoUrls: { cover: 'https://r2/c.jpg', exterior: [], interior: [], owner: 'https://r2/o.jpg', artworks: [] },
  ...over,
})

beforeEach(() => {
  vi.stubEnv('BREVO_API_KEY', 'key')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://artitude.test/')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(new Response('{}', { status: 201 }))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('e-mails à l’artiste', () => {
  test('e-mail en anglais et lien', async () => {
    await sendConfirmationEmail(reg({ language: 'en' }), 'tok')
    expect(lastBody().htmlContent).toContain('https://artitude.test/en/inscription/confirmer?token=tok')
    expect(lastBody().to[0].email).toBe('ada@example.com')
  })

  test('e-mail en français par défaut, expéditeur par défaut, HTML échappé', async () => {
    await sendConfirmationEmail(reg({ language: 'de' }), 'tok')
    const body = lastBody()
    expect(body.htmlContent).toContain('/fr/inscription/confirmer?token=tok')
    expect(body.sender.email).toBe('events@inrealart.com')
    expect(body.htmlContent).toContain('Atelier &lt;b&gt;Ada&lt;/b&gt;')
    expect(body.htmlContent).not.toContain('<b>Ada')
    expect(fetchMock.mock.calls[0][1].headers['api-key']).toBe('key')
  })

  test('expéditeur configurable', async () => {
    vi.stubEnv('BREVO_SENDER_EMAIL', 'x@y.fr')
    await sendConfirmationEmail(reg(), 'tok')
    expect(lastBody().sender.email).toBe('x@y.fr')
  })

  test('sans NEXT_PUBLIC_SITE_URL : échec explicite', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '')
    await expect(sendConfirmationEmail(reg(), 'tok')).rejects.toThrow(/NEXT_PUBLIC_SITE_URL/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test.each(['fr', 'en'])('fiche vérifiée (%s) : lien Maps, contact et délai', async (language) => {
    await sendVerifiedEmail(reg({ language }), 'https://maps.google.com/?cid=1')
    const html = lastBody().htmlContent as string
    expect(html).toContain('https://maps.google.com/?cid=1')
    expect(html).toContain('teaminrealart@gmail.com')
    expect(html).toContain(language === 'fr' ? '7 jours ouvrés' : '7 business days')
  })

  test('contact de la fiche configurable', async () => {
    vi.stubEnv('LISTING_CONTACT_EMAIL', 'contact@inrealart.com')
    await sendVerifiedEmail(reg(), 'https://maps.google.com/?cid=1')
    expect(lastBody().htmlContent).toContain('contact@inrealart.com')
  })

  test('en attente de revue', async () => {
    await sendPendingReviewEmail(reg({ language: 'en' }))
    expect(lastBody().to[0].email).toBe('ada@example.com')
    expect(lastBody().subject).toBeTruthy()
  })

  test('échec Brevo : erreur', async () => {
    fetchMock.mockResolvedValue(new Response('bad', { status: 400 }))
    await expect(sendPendingReviewEmail(reg())).rejects.toThrow(/Brevo/)
  })
})

describe('alertes équipe', () => {
  test('alerte de panne avec Excel', async () => {
    await alertTeam('PERSISTENT_FAILURE', reg(), 'boom')
    const body = lastBody()
    expect(body.attachment[0].name).toMatch(/\.xlsx$/)
    expect(body.attachment[0].content).toBe(Buffer.from('xlsx').toString('base64'))
    expect(body.to[0].email).toBe('teaminrealart@gmail.com')
    expect(body.subject).toContain('PERSISTENT_FAILURE')
    expect(body.htmlContent).toContain('boom')
  })

  test('Excel impossible à générer: alerte envoyée sans pièce jointe, avec mention', async () => {
    const { generateGmbExcel } = await import('@/lib/gmb-excel')
    vi.mocked(generateGmbExcel).mockRejectedValueOnce(new Error('ENOENT template ada@example.com'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await alertTeam('PERSISTENT_FAILURE', reg(), 'boom')
    const body = lastBody()
    expect(body.attachment).toBeUndefined()
    expect(body.htmlContent).toContain('boom')
    expect(body.htmlContent).toMatch(/n'a pas pu être généré/)
    expect(JSON.stringify(spy.mock.calls)).not.toContain('ada@example.com')
    spy.mockRestore()
  })

  test('destinataire configurable', async () => {
    vi.stubEnv('ALERT_RECIPIENT_EMAIL', 'ops@inrealart.com')
    await alertTeam('DAILY_CAP', reg())
    expect(lastBody().to[0].email).toBe('ops@inrealart.com')
  })

  test.each<AlertKind>([
    'PERSISTENT_FAILURE', 'GOOGLE_DUPLICATE', 'NAME_MATCH', 'CLOSED_TO_PUBLIC', 'NO_VERIFICATION_METHOD',
    'DAILY_CAP', 'NEVER_VERIFIED', 'PHOTO_REJECTED', 'GOOGLE_REJECTED',
  ])('alerte %s', async (kind) => {
    await alertTeam(kind, reg(), 'détail <script>')
    const html = lastBody().htmlContent as string
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('Ada Lovelace')
  })
})

describe('modèles Brevo optionnels', () => {
  test.each([
    ['fr', 'BREVO_TEMPLATE_ARTITUDE_CONFIRMATION_FR'],
    ['en', 'BREVO_TEMPLATE_ARTITUDE_CONFIRMATION_EN'],
  ])('confirmation (%s) : templateId + params, sans htmlContent', async (language, envName) => {
    vi.stubEnv(envName, '42')
    await sendConfirmationEmail(reg({ language }), 'tok en/+=')
    const body = lastBody()
    expect(body.templateId).toBe(42)
    expect(body.htmlContent).toBeUndefined()
    expect(body.subject).toBeUndefined()
    expect(body.to[0].email).toBe('ada@example.com')
    expect(body.sender.email).toBe('events@inrealart.com')
    expect(body.params).toEqual({
      FIRST_NAME: 'Ada',
      BUSINESS_NAME: 'Atelier <b>Ada</b>',
      CONFIRM_URL: `https://artitude.test/${language}/inscription/confirmer?token=tok%20en%2F%2B%3D`,
      DAYS: '7',
      CONTACT_EMAIL: 'teaminrealart@gmail.com',
    })
  })

  test.each([
    ['fr', 'BREVO_TEMPLATE_ARTITUDE_VERIFIED_FR'],
    ['en', 'BREVO_TEMPLATE_ARTITUDE_VERIFIED_EN'],
  ])('fiche vérifiée (%s) : templateId + params', async (language, envName) => {
    vi.stubEnv(envName, '7')
    vi.stubEnv('LISTING_CONTACT_EMAIL', 'contact@inrealart.com')
    await sendVerifiedEmail(reg({ language }), 'https://maps.google.com/?cid=1')
    const body = lastBody()
    expect(body.templateId).toBe(7)
    expect(body.htmlContent).toBeUndefined()
    expect(body.params).toEqual({
      FIRST_NAME: 'Ada',
      BUSINESS_NAME: 'Atelier <b>Ada</b>',
      MAPS_URL: 'https://maps.google.com/?cid=1',
      CONTACT_EMAIL: 'contact@inrealart.com',
    })
  })

  test.each([
    ['fr', 'BREVO_TEMPLATE_ARTITUDE_VERIFICATION_FR'],
    ['en', 'BREVO_TEMPLATE_ARTITUDE_VERIFICATION_EN'],
  ])('demande de vérification (%s) : templateId + params', async (language, envName) => {
    vi.stubEnv(envName, '9')
    vi.stubEnv('LISTING_CONTACT_EMAIL', 'contact@inrealart.com')
    await sendVerificationRequestEmail(reg({ language }), 'tok en/+=')
    const body = lastBody()
    expect(body.templateId).toBe(9)
    expect(body.htmlContent).toBeUndefined()
    expect(body.params).toEqual({
      FIRST_NAME: 'Ada',
      BUSINESS_NAME: 'Atelier <b>Ada</b>',
      VERIFY_URL: `https://artitude.test/${language}/inscription/verification?token=tok%20en%2F%2B%3D`,
      CONTACT_EMAIL: 'contact@inrealart.com',
    })
  })

  test.each([['fr', 'Recevoir mon code'], ['en', 'Get my code']])('demande de vérification (%s) sans modèle : HTML en ligne échappé', async (language, button) => {
    await sendVerificationRequestEmail(reg({ language }), 'tok')
    const body = lastBody()
    expect(body.templateId).toBeUndefined()
    expect(body.htmlContent).toContain(`https://artitude.test/${language}/inscription/verification?token=tok`)
    expect(body.htmlContent).toContain(button)
    expect(body.htmlContent).not.toContain('<b>Ada</b>')
    expect(body.to[0].email).toBe('ada@example.com')
  })

  test('demande de vérification : modèle d’une autre langue ignoré, sans URL du site : erreur', async () => {
    vi.stubEnv('BREVO_TEMPLATE_ARTITUDE_VERIFICATION_EN', '9')
    await sendVerificationRequestEmail(reg({ language: 'fr' }), 'tok')
    expect(lastBody().templateId).toBeUndefined()
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '')
    await expect(sendVerificationRequestEmail(reg(), 'tok')).rejects.toThrow(/NEXT_PUBLIC_SITE_URL/)
  })

  test('seule la variable de la langue de l’artiste s’applique', async () => {
    vi.stubEnv('BREVO_TEMPLATE_ARTITUDE_CONFIRMATION_EN', '42')
    await sendConfirmationEmail(reg({ language: 'fr' }), 'tok')
    expect(lastBody().templateId).toBeUndefined()
    expect(lastBody().htmlContent).toContain('/fr/inscription/confirmer?token=tok')
  })

  test.each(['', 'abc', '0', '-3', '4.5', '1e3', ' '])('valeur invalide %j ignorée : HTML en ligne', async (value) => {
    vi.stubEnv('BREVO_TEMPLATE_ARTITUDE_CONFIRMATION_FR', value)
    vi.stubEnv('BREVO_TEMPLATE_ARTITUDE_VERIFIED_FR', value)
    await sendConfirmationEmail(reg(), 'tok')
    expect(lastBody().templateId).toBeUndefined()
    expect(lastBody().htmlContent).toContain('confirmer?token=tok')
    await sendVerifiedEmail(reg(), 'https://maps.google.com/?cid=1')
    expect(lastBody().templateId).toBeUndefined()
    expect(lastBody().htmlContent).toContain('https://maps.google.com/?cid=1')
  })

  test('le modèle ne s’applique pas à l’e-mail de revue manuelle', async () => {
    vi.stubEnv('BREVO_TEMPLATE_ARTITUDE_CONFIRMATION_FR', '42')
    await sendPendingReviewEmail(reg())
    expect(lastBody().templateId).toBeUndefined()
    expect(lastBody().htmlContent).toBeTruthy()
  })

  test('échec Brevo avec modèle : erreur', async () => {
    vi.stubEnv('BREVO_TEMPLATE_ARTITUDE_CONFIRMATION_FR', '42')
    fetchMock.mockResolvedValue(new Response('bad', { status: 400 }))
    await expect(sendConfirmationEmail(reg(), 'tok')).rejects.toThrow(/Brevo/)
  })
})
