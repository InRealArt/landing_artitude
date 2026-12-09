import { NextRequest, NextResponse } from 'next/server'
import { isAutoCreationEnabled } from '@/lib/registration/config'
import { readTokenBody } from '@/lib/registration/request'
import { loadVerificationContext } from '@/lib/registration/verification'

export const maxDuration = 60

// Aucune donnée Google (identifiant de fiche, de vérification) ni numéro complet dans la réponse.
export async function POST(req: NextRequest) {
  if (!isAutoCreationEnabled()) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const input = await readTokenBody(req)
  if (!input) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

  try {
    return NextResponse.json(await loadVerificationContext(input.token))
  } catch (err) {
    console.error('[registration] verification state failed:', err instanceof Error ? err.name : 'unknown error')
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
