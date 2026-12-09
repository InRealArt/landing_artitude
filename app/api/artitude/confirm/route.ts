import { after, NextRequest, NextResponse } from 'next/server'
import { isAutoCreationEnabled } from '@/lib/registration/config'
import { confirmRegistration } from '@/lib/registration/confirm'
import { provisionRegistration } from '@/lib/registration/provision'

export const maxDuration = 300

export async function POST(req: NextRequest) {
  if (!isAutoCreationEnabled()) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let token: unknown
  try {
    const body: unknown = await req.json()
    token = body && typeof body === 'object' ? (body as { token?: unknown }).token : undefined
  } catch {
    token = undefined
  }
  if (typeof token !== 'string' || !token || token.length > 200) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  try {
    const { outcome, publicId } = await confirmRegistration(token)
    if (outcome === 'CONFIRMED' && publicId) {
      // Après la réponse : le provisionnement Google ne retarde pas l'artiste.
      after(async () => {
        try {
          await provisionRegistration(publicId)
        } catch (err) {
          console.error('[registration] provisioning failed:', err instanceof Error ? err.name : 'unknown error')
        }
      })
    }
    // Aucun identifiant Google ni jeton dans la réponse.
    return NextResponse.json({ outcome })
  } catch (err) {
    console.error('[registration] confirmation failed:', err instanceof Error ? err.name : 'unknown error')
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
