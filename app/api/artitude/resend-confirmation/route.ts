import { NextRequest, NextResponse } from 'next/server'
import { isAutoCreationEnabled } from '@/lib/registration/config'
import { resendConfirmation } from '@/lib/registration/submit'

export async function POST(req: NextRequest) {
  if (!isAutoCreationEnabled()) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Même réponse quoi qu'il arrive : on ne révèle pas si l'adresse est inscrite.
  try {
    const body: unknown = await req.json()
    const email = body && typeof body === 'object' ? (body as { email?: unknown }).email : undefined
    if (typeof email === 'string') await resendConfirmation(email)
  } catch {
    // corps invalide : ignoré
  }
  return NextResponse.json({ success: true })
}
