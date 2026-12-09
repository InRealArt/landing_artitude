import { NextRequest } from 'next/server'

/** Corps JSON {token, ...} d'une route de vérification : null si le JSON ou le jeton est invalide. */
export async function readTokenBody(req: NextRequest): Promise<{ token: string; body: Record<string, unknown> } | null> {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return null
  }
  if (!body || typeof body !== 'object') return null
  const token = (body as { token?: unknown }).token
  if (typeof token !== 'string' || !token || token.length > 200) return null
  return { token, body: body as Record<string, unknown> }
}
