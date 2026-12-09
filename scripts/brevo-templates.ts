/**
 * Modèles d'e-mails transactionnels Brevo (confirmation, vérification par SMS et fiche publiée, FR/EN).
 *
 *   pnpm brevo:templates preview <dossier>   rend les 6 modèles avec des valeurs d'exemple (local, sans réseau)
 *   pnpm brevo:templates sync                crée ou met à jour les modèles dans Brevo, affiche les variables d'environnement
 *   pnpm brevo:templates list                liste les modèles Brevo existants
 *
 * sync et list lisent BREVO_API_KEY dans l'environnement (jamais affichée).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import en from '../dictionaries/en.json'
import fr from '../dictionaries/fr.json'

const API = 'https://api.brevo.com/v3/smtp/templates'
const TEMPLATES_DIR = path.join(process.cwd(), 'templates', 'emails')

type Template = { file: string; name: string; subject: string; env: string }

const TEMPLATES: Template[] = [
  { file: 'confirmation.fr.html', name: 'Artitude - Confirmation (FR)', subject: fr.registration.emails.confirmation.subject, env: 'BREVO_TEMPLATE_ARTITUDE_CONFIRMATION_FR' },
  { file: 'confirmation.en.html', name: 'Artitude - Confirmation (EN)', subject: en.registration.emails.confirmation.subject, env: 'BREVO_TEMPLATE_ARTITUDE_CONFIRMATION_EN' },
  { file: 'verification.fr.html', name: 'Artitude - Vérification (FR)', subject: fr.registration.emails.verificationRequest.subject, env: 'BREVO_TEMPLATE_ARTITUDE_VERIFICATION_FR' },
  { file: 'verification.en.html', name: 'Artitude - Vérification (EN)', subject: en.registration.emails.verificationRequest.subject, env: 'BREVO_TEMPLATE_ARTITUDE_VERIFICATION_EN' },
  { file: 'verified.fr.html', name: 'Artitude - Fiche publiée (FR)', subject: fr.registration.emails.verified.subject, env: 'BREVO_TEMPLATE_ARTITUDE_VERIFIED_FR' },
  { file: 'verified.en.html', name: 'Artitude - Fiche publiée (EN)', subject: en.registration.emails.verified.subject, env: 'BREVO_TEMPLATE_ARTITUDE_VERIFIED_EN' },
]

const SAMPLE_PARAMS: Record<string, string> = {
  FIRST_NAME: 'Camille',
  BUSINESS_NAME: 'Atelier Camille Durand',
  CONFIRM_URL: 'https://artitude.example/fr/inscription/confirmer?token=exemple-de-jeton',
  VERIFY_URL: 'https://artitude.example/fr/inscription/verification?token=exemple-de-jeton',
  DAYS: '7',
  MAPS_URL: 'https://maps.google.com/?cid=1234567890',
  CONTACT_EMAIL: 'contact@example.com',
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** Rendu local équivalent à {{ params.X }} de Brevo (valeur échappée). */
export function renderTemplate(html: string, params: Record<string, string>): string {
  return html.replace(/\{\{\s*params\.(\w+)\s*\}\}/g, (_, key: string) => escapeHtml(params[key] ?? ''))
}

function usage(): never {
  console.error('Usage: brevo:templates preview <dossier> | sync | list')
  process.exit(2)
}

function apiKey(): string {
  const key = process.env.BREVO_API_KEY
  if (!key) {
    console.error('BREVO_API_KEY manquante dans l\'environnement (.env.local).')
    process.exit(1)
  }
  return key
}

async function brevo(method: string, url: string, body?: unknown): Promise<unknown> {
  const res = await fetch(url, {
    method,
    headers: { 'api-key': apiKey(), 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`Brevo ${method} ${url} a échoué (${res.status}): ${await res.text().catch(() => '')}`)
  const text = await res.text()
  return text ? JSON.parse(text) : {}
}

async function listExisting(): Promise<{ id: number; name: string; isActive?: boolean }[]> {
  const all: { id: number; name: string; isActive?: boolean }[] = []
  for (let offset = 0; ; offset += 50) {
    const page = (await brevo('GET', `${API}?templateStatus=true&limit=50&offset=${offset}`)) as {
      templates?: { id: number; name: string; isActive?: boolean }[]
    }
    const templates = page.templates ?? []
    all.push(...templates)
    if (templates.length < 50) return all
  }
}

async function preview(dir: string | undefined): Promise<void> {
  if (!dir) usage()
  await mkdir(dir, { recursive: true })
  for (const t of TEMPLATES) {
    const lang = t.file.includes('.en.') ? 'en' : 'fr'
    const html = renderTemplate(await readFile(path.join(TEMPLATES_DIR, t.file), 'utf8'), {
      ...SAMPLE_PARAMS,
      CONFIRM_URL: SAMPLE_PARAMS.CONFIRM_URL.replace('/fr/', `/${lang}/`),
      VERIFY_URL: SAMPLE_PARAMS.VERIFY_URL.replace('/fr/', `/${lang}/`),
    })
    if (/\{\{|\}\}/.test(html)) throw new Error(`${t.file}: placeholder non remplacé`)
    await writeFile(path.join(dir, t.file), html)
    console.log(path.join(dir, t.file))
  }
}

async function list(): Promise<void> {
  for (const t of await listExisting()) console.log(`${t.id} | ${t.name} | ${t.isActive ? 'actif' : 'inactif'}`)
}

async function sync(): Promise<void> {
  const existing = await listExisting()
  const senderEmail = process.env.BREVO_SENDER_EMAIL || 'events@inrealart.com'
  const lines: string[] = []
  for (const t of TEMPLATES) {
    const payload = {
      templateName: t.name,
      subject: t.subject,
      htmlContent: await readFile(path.join(TEMPLATES_DIR, t.file), 'utf8'),
      sender: { name: 'Artitude', email: senderEmail },
      isActive: true,
    }
    const found = existing.find((e) => e.name === t.name)
    let id: number
    if (found) {
      await brevo('PUT', `${API}/${found.id}`, payload)
      id = found.id
      console.log(`Mis à jour : ${t.name} (#${id})`)
    } else {
      const created = (await brevo('POST', API, payload)) as { id: number }
      id = created.id
      console.log(`Créé : ${t.name} (#${id})`)
    }
    lines.push(`${t.env}=${id}`)
  }
  console.log('\nÀ ajouter dans .env.local puis dans Vercel :')
  for (const l of lines) console.log(l)
}

async function main(): Promise<void> {
  const [command, arg] = process.argv.slice(2)
  if (command === 'preview') return preview(arg)
  if (command === 'sync') return sync()
  if (command === 'list') return list()
  usage()
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Erreur inconnue')
  process.exit(1)
})
