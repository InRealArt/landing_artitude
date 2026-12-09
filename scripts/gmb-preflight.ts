/**
 * Contrôles préalables à la création automatique des fiches Google Business Profile.
 *
 * Lecture seule : le seul POST vers Google est une création en `validateOnly=true`,
 * qui ne crée rien. Le script n'affiche jamais de jeton ni de clé.
 *
 * Lancement : `pnpm gmb:preflight` (les variables sont lues depuis .env puis .env.local).
 */
import { getAccessToken } from '../lib/gmb-client'

const ACCOUNT_API = 'https://mybusinessaccountmanagement.googleapis.com/v1'
const INFO_API = 'https://mybusinessbusinessinformation.googleapis.com/v1'
const VERIFICATION_API = 'https://mybusinessverifications.googleapis.com/v1'
const BREVO_API = 'https://api.brevo.com/v3'
const REQUIRED_SCOPE = 'https://www.googleapis.com/auth/business.manage'
const CATEGORY = 'gcid:art_studio'

const REQUIRED_ENV = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REFRESH_TOKEN',
  'GOOGLE_GMB_ACCOUNT_ID',
  'BREVO_API_KEY',
] as const

type Status = 'OK' | 'ÉCHEC' | 'IGNORÉ'
const results: { name: string; status: Status }[] = []

/** Secrets à masquer dans tout ce qui est affiché. */
const secrets: string[] = []

function redact(text: string): string {
  let out = text
  for (const s of secrets) if (s) out = out.split(s).join('[masqué]')
  return out
}

function report(name: string, status: Status, details: string[] = []) {
  results.push({ name, status })
  const icon = status === 'OK' ? '✅' : status === 'ÉCHEC' ? '❌' : '⏭️ '
  console.log(`\n${icon} ${name} : ${status}`)
  for (const line of details) console.log(`   ${redact(line)}`)
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function describeError(res: Response, body: unknown): string {
  const raw = typeof body === 'string' ? body : JSON.stringify(body)
  return `HTTP ${res.status} : ${redact(raw).slice(0, 600)}`
}

async function google(token: string, url: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  })
  return { res, body: await readBody(res) }
}

function normalizeAccount(id: string): string {
  return id.startsWith('accounts/') ? id : `accounts/${id}`
}

async function main() {
  console.log('Contrôles préalables GMB (lecture seule)')

  // 0. Variables d'environnement : seuls les noms manquants sont affichés.
  const missing = REQUIRED_ENV.filter((k) => !process.env[k])
  report(
    "Variables d'environnement",
    missing.length ? 'ÉCHEC' : 'OK',
    missing.length ? [`Manquantes : ${missing.join(', ')}`] : [],
  )
  // L'identifiant du compte n'est pas un secret : il reste lisible.
  for (const k of REQUIRED_ENV) if (k !== 'GOOGLE_GMB_ACCOUNT_ID' && process.env[k]) secrets.push(process.env[k]!)

  // Jeton d'accès
  let token: string | null = null
  try {
    token = await getAccessToken()
    if (!token) throw new Error("Google n'a pas renvoyé de jeton d'accès")
    secrets.push(token)
  } catch (err) {
    report("Obtention du jeton d'accès Google", 'ÉCHEC', [String(err instanceof Error ? err.message : err)])
  }

  const account = process.env.GOOGLE_GMB_ACCOUNT_ID ? normalizeAccount(process.env.GOOGLE_GMB_ACCOUNT_ID) : null
  let firstLocation: string | null = null

  if (token) {
    // 1. Périmètre du jeton
    try {
      const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`)
      const body = (await readBody(res)) as { scope?: string; expires_in?: string }
      if (!res.ok) {
        report('1. Périmètre OAuth', 'ÉCHEC', [describeError(res, body)])
      } else {
        const scopes = (body.scope ?? '').split(' ').filter(Boolean)
        report('1. Périmètre OAuth', scopes.includes(REQUIRED_SCOPE) ? 'OK' : 'ÉCHEC', [
          `Périmètres : ${scopes.join(', ') || '(aucun)'}`,
          `Expiration du jeton d'accès dans ${body.expires_in ?? '?'} s`,
        ])
      }
    } catch (err) {
      report('1. Périmètre OAuth', 'ÉCHEC', [String(err)])
    }

    // 2. Compte cible
    if (!account) {
      report('2. Compte Business Profile', 'IGNORÉ', ['GOOGLE_GMB_ACCOUNT_ID absent'])
    } else {
      try {
        type Account = { name: string; accountName?: string; type?: string; role?: string; verificationState?: string }
        const accounts: Account[] = []
        let pageToken: string | undefined
        let failed: string | null = null
        do {
          const url = new URL(`${ACCOUNT_API}/accounts`)
          url.searchParams.set('pageSize', '20')
          if (pageToken) url.searchParams.set('pageToken', pageToken)
          const { res, body } = await google(token, url.toString())
          if (!res.ok) {
            failed = describeError(res, body)
            break
          }
          const page = body as { accounts?: Account[]; nextPageToken?: string }
          accounts.push(...(page.accounts ?? []))
          pageToken = page.nextPageToken
        } while (pageToken)

        if (failed) {
          report('2. Compte Business Profile', 'ÉCHEC', [failed])
        } else {
          const target = accounts.find((a) => a.name === account)
          const lines = [`Comptes accessibles avec ce jeton : ${accounts.length}`]
          for (const a of accounts) {
            lines.push(
              `${a.name === account ? '→' : ' '} ${a.name} | ${a.accountName ?? '?'} | type ${a.type ?? '?'} | rôle ${a.role ?? '?'} | ${a.verificationState ?? '?'}`,
            )
          }
          if (!target) lines.push(`${account} ne figure pas dans la liste`)
          report('2. Compte Business Profile', target ? 'OK' : 'ÉCHEC', lines)
        }
      } catch (err) {
        report('2. Compte Business Profile', 'ÉCHEC', [String(err)])
      }
    }

    // 3. Fiches existantes
    if (!account) {
      report('3. Fiches existantes', 'IGNORÉ', ['GOOGLE_GMB_ACCOUNT_ID absent'])
    } else {
      try {
        const { res, body } = await google(token, `${INFO_API}/${account}/locations?readMask=name,title,categories&pageSize=10`)
        if (!res.ok) {
          report('3. Fiches existantes', 'ÉCHEC', [describeError(res, body)])
        } else {
          type Loc = { name: string; title?: string; categories?: { primaryCategory?: { name?: string; displayName?: string } } }
          const page = body as { locations?: Loc[]; nextPageToken?: string; totalSize?: number }
          const locations = page.locations ?? []
          firstLocation = locations[0]?.name ?? null
          report('3. Fiches existantes', 'OK', [
            `Fiches sur la première page : ${locations.length}${page.nextPageToken ? ' (il y en a davantage)' : ''}`,
            ...(page.totalSize !== undefined ? [`Total annoncé : ${page.totalSize}`] : []),
            ...locations.map(
              (l) =>
                `- ${l.name} | ${l.title ?? '?'} | catégorie ${l.categories?.primaryCategory?.name ?? '?'} (${l.categories?.primaryCategory?.displayName ?? '?'})`,
            ),
          ])
        }
      } catch (err) {
        report('3. Fiches existantes', 'ÉCHEC', [String(err)])
      }
    }

    // 4. Catégorie : Google peut nommer les catégories « gcid:… » ou « categories/gcid:… »
    try {
      const lines: string[] = []
      let found: { name: string; displayName?: string } | undefined
      for (const name of [CATEGORY, `categories/${CATEGORY}`]) {
        const url = new URL(`${INFO_API}/categories:batchGet`)
        url.searchParams.set('names', name)
        url.searchParams.set('languageCode', 'fr')
        url.searchParams.set('regionCode', 'FR')
        url.searchParams.set('view', 'BASIC')
        const { res, body } = await google(token, url.toString())
        if (!res.ok) {
          lines.push(`batchGet « ${name} » : ${describeError(res, body)}`)
          continue
        }
        const cats = (body as { categories?: { name: string; displayName?: string }[] }).categories ?? []
        lines.push(`batchGet « ${name} » : ${cats.map((c) => `${c.name} (${c.displayName ?? '?'})`).join(', ') || '(vide)'}`)
        found ??= cats.find((c) => c.name.endsWith(CATEGORY))
      }
      // Recherche par libellé, pour voir les catégories proches
      const list = new URL(`${INFO_API}/categories`)
      list.searchParams.set('regionCode', 'FR')
      list.searchParams.set('languageCode', 'fr')
      list.searchParams.set('view', 'BASIC')
      list.searchParams.set('pageSize', '20')
      list.searchParams.set('filter', 'displayName=atelier')
      const { res, body } = await google(token, list.toString())
      if (!res.ok) lines.push(`Recherche « atelier » : ${describeError(res, body)}`)
      else {
        const cats = (body as { categories?: { name: string; displayName?: string }[] }).categories ?? []
        lines.push(`Recherche « atelier » : ${cats.map((c) => `${c.name} (${c.displayName ?? '?'})`).join(', ') || '(aucun résultat)'}`)
        found ??= cats.find((c) => c.name.endsWith(CATEGORY))
      }
      report(`4. Catégorie ${CATEGORY}`, found ? 'OK' : 'ÉCHEC', [
        found ? `Trouvée : ${found.name} (${found.displayName ?? '?'})` : 'Catégorie introuvable',
        ...lines,
      ])
    } catch (err) {
      report(`4. Catégorie ${CATEGORY}`, 'ÉCHEC', [String(err)])
    }

    // 5. Création fictive, en simple validation
    if (!account) {
      report('5. Création en validateOnly', 'IGNORÉ', ['GOOGLE_GMB_ACCOUNT_ID absent'])
    } else {
      try {
        const location = {
          title: 'Atelier Test Artitude',
          languageCode: 'fr',
          categories: { primaryCategory: { name: CATEGORY } },
          storefrontAddress: {
            regionCode: 'FR',
            languageCode: 'fr',
            postalCode: '75011',
            locality: 'Paris',
            addressLines: ['10 rue de la Roquette'],
          },
          phoneNumbers: { primaryPhone: '+33 1 23 45 67 89' },
          websiteUri: 'https://example.com',
        }
        const { res, body } = await google(token, `${INFO_API}/${account}/locations?validateOnly=true`, {
          method: 'POST',
          body: JSON.stringify(location),
        })
        report('5. Création en validateOnly', res.ok ? 'OK' : 'ÉCHEC', [
          res.ok ? 'Google accepte la fiche fictive (rien n’a été créé)' : describeError(res, body),
        ])
      } catch (err) {
        report('5. Création en validateOnly', 'ÉCHEC', [String(err)])
      }
    }

    // 6. Méthodes de vérification, seulement si une fiche existe déjà
    if (!firstLocation) {
      report('6. Méthodes de vérification', 'IGNORÉ', ['Aucune fiche existante sur le compte'])
    } else {
      try {
        const { res, body } = await google(token, `${VERIFICATION_API}/${firstLocation}:fetchVerificationOptions`, {
          method: 'POST',
          body: JSON.stringify({ languageCode: 'fr' }),
        })
        if (!res.ok) {
          report('6. Méthodes de vérification', 'ÉCHEC', [describeError(res, body)])
        } else {
          const options = (body as { options?: Record<string, unknown>[] }).options ?? []
          // Seules les méthodes sont affichées, pas les destinations (téléphone, adresse, e-mail).
          report('6. Méthodes de vérification', 'OK', [
            `Fiche testée : ${firstLocation}`,
            `Méthodes proposées : ${options.map((o) => String(o.verificationMethod ?? '?')).join(', ') || '(aucune)'}`,
          ])
        }
      } catch (err) {
        report('6. Méthodes de vérification', 'ÉCHEC', [String(err)])
      }
    }
  }

  // 7. Brevo : expéditeurs et domaines
  const brevoKey = process.env.BREVO_API_KEY
  if (!brevoKey) {
    report('7. Expéditeurs Brevo', 'IGNORÉ', ['BREVO_API_KEY absent'])
  } else {
    try {
      const headers = { 'api-key': brevoKey, Accept: 'application/json' }
      const [senders, domains] = await Promise.all([
        fetch(`${BREVO_API}/senders`, { headers }),
        fetch(`${BREVO_API}/senders/domains`, { headers }),
      ])
      const sendersBody = (await readBody(senders)) as { senders?: { name?: string; email?: string; active?: boolean }[] }
      const domainsBody = (await readBody(domains)) as {
        domains?: { domain_name?: string; authenticated?: boolean; verified?: boolean }[]
      }
      const lines: string[] = []
      if (!senders.ok) lines.push(`Expéditeurs : ${describeError(senders, sendersBody)}`)
      else
        for (const s of sendersBody.senders ?? [])
          lines.push(`Expéditeur ${s.email ?? '?'} (${s.name ?? '?'}) : ${s.active ? 'actif' : 'inactif'}`)
      if (!domains.ok) lines.push(`Domaines : ${describeError(domains, domainsBody)}`)
      else
        for (const d of domainsBody.domains ?? [])
          lines.push(
            `Domaine ${d.domain_name ?? '?'} : ${d.authenticated ? 'authentifié' : 'non authentifié'}, ${d.verified ? 'vérifié' : 'non vérifié'}`,
          )
      report('7. Expéditeurs Brevo', senders.ok && domains.ok ? 'OK' : 'ÉCHEC', lines)
    } catch (err) {
      report('7. Expéditeurs Brevo', 'ÉCHEC', [String(err)])
    }
  }

  const failures = results.filter((r) => r.status === 'ÉCHEC')
  console.log(`\nBilan : ${results.length - failures.length}/${results.length} sans échec`)
  if (failures.length) {
    console.log(`Échecs : ${failures.map((f) => f.name).join(' ; ')}`)
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error(redact(String(err instanceof Error ? err.message : err)))
  process.exitCode = 1
})
