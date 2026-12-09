const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

/** Vérifie un jeton Turnstile côté serveur. Refuse (false) en cas de doute : jeton vide, erreur HTTP ou réseau. */
export async function verifyTurnstile(token: string, ip?: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY
  if (!secret) throw new Error('TURNSTILE_SECRET_KEY not configured')
  if (!token) return false
  const body = new URLSearchParams({ secret, response: token })
  if (ip) body.set('remoteip', ip)
  try {
    const res = await fetch(VERIFY_URL, { method: 'POST', body })
    if (!res.ok) return false
    const data = (await res.json()) as { success?: boolean }
    return data.success === true
  } catch {
    return false
  }
}
