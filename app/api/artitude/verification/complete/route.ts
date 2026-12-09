import { NextRequest, NextResponse } from 'next/server'
import { isAutoCreationEnabled } from '@/lib/registration/config'
import { readTokenBody } from '@/lib/registration/request'
import { submitCode } from '@/lib/registration/verification'

export const maxDuration = 60

// Aucune donnée Google (identifiant de fiche, de vérification) ni numéro complet dans la réponse.
export async function POST(req: NextRequest) {
  if (!isAutoCreationEnabled()) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const input = await readTokenBody(req)
  if (!input) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const pin = input.body.pin
  if (typeof pin !== 'string' || pin.length > 20) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

  try {
    return NextResponse.json(await submitCode(input.token, pin))
  } catch (err) {
    console.error('[registration] verification complete failed:', err instanceof Error ? err.name : 'unknown error')
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
