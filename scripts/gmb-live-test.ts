/**
 * Test réel de création et de vérification d'une fiche Google Business Profile (tâche 1, étape 5).
 *
 * Écrit chez Google : à lancer seulement avec l'accord de l'utilisateur, une commande à la fois.
 * Données de test et état (fiche, vérification) dans .gmb-live-test.json, ignoré par Git.
 * N'affiche jamais de jeton ni de clé.
 *
 *   pnpm gmb:live-test create              crée la fiche
 *   pnpm gmb:live-test photo <url>         ajoute une photo (URL publique)
 *   pnpm gmb:live-test photo-file <chemin> ajoute une photo depuis un fichier local (converti en JPEG si besoin)
 *   pnpm gmb:live-test options             méthodes de vérification proposées
 *   pnpm gmb:live-test verify <METHODE>    lance la vérification (SMS, PHONE_CALL, EMAIL, ADDRESS, AUTO…)
 *   pnpm gmb:live-test complete <code>     termine la vérification avec le code reçu
 *   pnpm gmb:live-test status              état de la fiche et des vérifications
 *   pnpm gmb:live-test delete              supprime la fiche
 */
import { readFileSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { getAccessToken } from '../lib/gmb-client'

const INFO_API = 'https://mybusinessbusinessinformation.googleapis.com/v1'
const VERIFICATION_API = 'https://mybusinessverifications.googleapis.com/v1'
const V4_API = 'https://mybusiness.googleapis.com/v4'
const CATEGORY = 'categories/gcid:art_studio'
const STATE_FILE = '.gmb-live-test.json'

type TestFile = {
  data: {
    title: string
    addressLines: string[]
    postalCode: string
    locality: string
    regionCode: string
    phone: string
    email: string
    websiteUri: string
    days: string[]
    openHour: number
    closeHour: number
  }
  state: { location?: string; requestId?: string; verification?: string; method?: string }
}

const secrets: string[] = []
const redact = (t: string) => secrets.reduce((out, s) => (s ? out.split(s).join('[masqué]') : out), t)
const show = (label: string, value: unknown) =>
  console.log(`\n${label}\n${redact(typeof value === 'string' ? value : JSON.stringify(value, null, 2))}`)

function load(): TestFile {
  return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as TestFile
}
function save(file: TestFile) {
  writeFileSync(STATE_FILE, JSON.stringify(file, null, 2) + '\n')
}

function account(): string {
  const id = process.env.GOOGLE_GMB_ACCOUNT_ID
  if (!id) throw new Error('GOOGLE_GMB_ACCOUNT_ID manquant')
  return id.startsWith('accounts/') ? id : `accounts/${id}`
}

let token = ''
async function call(url: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init.headers },
  })
  const text = await res.text()
  let body: unknown = text
  try {
    body = text ? JSON.parse(text) : {}
  } catch {}
  return { ok: res.ok, status: res.status, body }
}

function requireLocation(file: TestFile): string {
  if (!file.state.location) throw new Error("Aucune fiche de test enregistrée : lancer d'abord « create »")
  return file.state.location
}

async function create(file: TestFile) {
  if (file.state.location) throw new Error(`Une fiche de test existe déjà : ${file.state.location}`)
  const d = file.data
  const location = {
    title: d.title,
    languageCode: 'fr',
    categories: { primaryCategory: { name: CATEGORY } },
    storefrontAddress: {
      regionCode: d.regionCode,
      languageCode: 'fr',
      postalCode: d.postalCode,
      locality: d.locality,
      addressLines: d.addressLines,
    },
    phoneNumbers: { primaryPhone: d.phone },
    websiteUri: d.websiteUri,
    regularHours: {
      periods: d.days.map((day) => ({
        openDay: day,
        openTime: { hours: d.openHour },
        closeDay: day,
        closeTime: { hours: d.closeHour },
      })),
    },
    profile: { description: 'Fiche de test Artitude, supprimée à la fin du test.' },
  }
  // requestId rend la création idempotente si la commande est relancée
  file.state.requestId ??= crypto.randomUUID()
  save(file)
  const r = await call(`${INFO_API}/${account()}/locations?requestId=${file.state.requestId}`, {
    method: 'POST',
    body: JSON.stringify(location),
  })
  show(`Création : HTTP ${r.status}`, r.body)
  if (r.ok) {
    file.state.location = (r.body as { name: string }).name
    save(file)
    console.log(`\nFiche créée : ${file.state.location}`)
  }
}

async function photo(file: TestFile, url?: string) {
  if (!url) throw new Error('Usage : photo <url publique>')
  const loc = requireLocation(file)
  const r = await call(`${V4_API}/${account()}/${loc}/media`, {
    method: 'POST',
    body: JSON.stringify({ mediaFormat: 'PHOTO', locationAssociation: { category: 'ADDITIONAL' }, sourceUrl: url }),
  })
  show(`Photo : HTTP ${r.status}`, r.body)
}

async function photoFile(file: TestFile, path?: string) {
  if (!path) throw new Error('Usage : photo-file <chemin>')
  const loc = requireLocation(file)
  // Google n'accepte que JPG et PNG, de 10 Ko à 5 Mo, au moins 250 × 250 px
  const input = readFileSync(path)
  const meta = await sharp(input).metadata()
  console.log(`Fichier : ${meta.format}, ${meta.width} × ${meta.height} px, ${input.length} octets`)
  if ((meta.width ?? 0) < 250 || (meta.height ?? 0) < 250) throw new Error('Image trop petite : 250 × 250 px minimum')
  let bytes: Uint8Array = input
  if (meta.format !== 'jpeg' && meta.format !== 'png') {
    bytes = await sharp(input).rotate().jpeg({ quality: 90 }).toBuffer()
    console.log(`Converti en JPEG : ${bytes.length} octets`)
  }
  if (bytes.length < 10240 || bytes.length > 5 * 1024 * 1024) throw new Error('Poids hors limites : entre 10 Ko et 5 Mo')
  const contentType = meta.format === 'png' ? 'image/png' : 'image/jpeg'

  // 1. Réserver un emplacement d'envoi
  const start = await call(`${V4_API}/${account()}/${loc}/media:startUpload`, { method: 'POST', body: '{}' })
  show(`Réservation de l'envoi : HTTP ${start.status}`, start.body)
  if (!start.ok) return
  const resourceName = (start.body as { resourceName: string }).resourceName

  // 2. Envoyer les octets
  const upload = await fetch(`https://mybusiness.googleapis.com/upload/v1/media/${resourceName}?upload_type=media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
    body: new Uint8Array(bytes),
  })
  show(`Envoi du fichier : HTTP ${upload.status}`, await upload.text())
  if (!upload.ok) return

  // 3. Créer le média sur la fiche
  const r = await call(`${V4_API}/${account()}/${loc}/media`, {
    method: 'POST',
    body: JSON.stringify({
      mediaFormat: 'PHOTO',
      locationAssociation: { category: 'ADDITIONAL' },
      dataRef: { resourceName },
    }),
  })
  show(`Photo : HTTP ${r.status}`, r.body)
}

async function options(file: TestFile) {
  const loc = requireLocation(file)
  const r = await call(`${VERIFICATION_API}/${loc}:fetchVerificationOptions`, {
    method: 'POST',
    body: JSON.stringify({ languageCode: 'fr' }),
  })
  show(`Méthodes de vérification : HTTP ${r.status}`, r.body)
}

async function verify(file: TestFile, method?: string) {
  if (!method) throw new Error('Usage : verify <METHODE>')
  const loc = requireLocation(file)
  const d = file.data
  const body: Record<string, unknown> = { method, languageCode: 'fr' }
  if (method === 'SMS' || method === 'PHONE_CALL') body.phoneNumber = d.phone
  if (method === 'EMAIL') body.emailAddress = d.email
  if (method === 'ADDRESS') body.mailerContact = d.title
  const r = await call(`${VERIFICATION_API}/${loc}:verify`, { method: 'POST', body: JSON.stringify(body) })
  show(`Lancement de la vérification (${method}) : HTTP ${r.status}`, r.body)
  if (r.ok) {
    const v = (r.body as { verification?: { name?: string } }).verification
    if (v?.name) {
      file.state.verification = v.name
      file.state.method = method
      save(file)
    }
  }
}

async function complete(file: TestFile, pin?: string) {
  if (!pin) throw new Error('Usage : complete <code>')
  if (!file.state.verification) throw new Error("Aucune vérification en cours : lancer d'abord « verify »")
  const r = await call(`${VERIFICATION_API}/${file.state.verification}:complete`, {
    method: 'POST',
    body: JSON.stringify({ pin }),
  })
  show(`Fin de la vérification : HTTP ${r.status}`, r.body)
}

async function status(file: TestFile) {
  const loc = requireLocation(file)
  const [verifications, voice, info] = await Promise.all([
    call(`${VERIFICATION_API}/${loc}/verifications`),
    call(`${VERIFICATION_API}/${loc}/VoiceOfMerchantState`),
    call(`${INFO_API}/${loc}?readMask=name,title,metadata`),
  ])
  show(`Fiche : HTTP ${info.status}`, info.body)
  show(`Vérifications : HTTP ${verifications.status}`, verifications.body)
  show(`État « Voice of Merchant » : HTTP ${voice.status}`, voice.body)
}

async function remove(file: TestFile) {
  const loc = requireLocation(file)
  const r = await call(`${INFO_API}/${loc}`, { method: 'DELETE' })
  show(`Suppression : HTTP ${r.status}`, r.body)
  if (r.ok) {
    file.state = {}
    save(file)
    console.log('\nFiche supprimée, état remis à zéro.')
  }
}

async function main() {
  const [command, arg] = process.argv.slice(2)
  for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'])
    if (process.env[k]) secrets.push(process.env[k]!)
  token = await getAccessToken()
  secrets.push(token)
  const file = load()
  const commands: Record<string, () => Promise<void>> = {
    create: () => create(file),
    photo: () => photo(file, arg),
    'photo-file': () => photoFile(file, arg),
    options: () => options(file),
    verify: () => verify(file, arg),
    complete: () => complete(file, arg),
    status: () => status(file),
    delete: () => remove(file),
  }
  const run = command ? commands[command] : undefined
  if (!run) throw new Error(`Commande inconnue. Commandes : ${Object.keys(commands).join(', ')}`)
  await run()
}

main().catch((err) => {
  console.error(redact(String(err instanceof Error ? err.message : err)))
  process.exitCode = 1
})
