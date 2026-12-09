import { NextRequest, NextResponse } from 'next/server'
import { isAutoCreationEnabled } from '@/lib/registration/config'
import { parseRegistration, validatePhotos } from '@/lib/registration/parse'
import { EmailFailedError, submitRegistration } from '@/lib/registration/submit'
import { verifyTurnstile } from '@/lib/turnstile'

function clientIp(req: NextRequest): string | undefined {
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || undefined
}

export async function POST(req: NextRequest) {
  if (!isAutoCreationEnabled()) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  try {
    let formData: FormData
    try {
      formData = await req.formData()
    } catch {
      return NextResponse.json({ error: 'Invalid form data' }, { status: 400 })
    }

    const parsed = parseRegistration(formData)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const photoError = await validatePhotos(parsed.photos)
    if (photoError) return NextResponse.json({ error: photoError }, { status: 400 })

    if (!(await verifyTurnstile(parsed.data.turnstileToken, clientIp(req)))) {
      return NextResponse.json({ error: 'TURNSTILE_FAILED' }, { status: 403 })
    }

    await submitRegistration(parsed.data, parsed.photos)
    return NextResponse.json({ success: true })
  } catch (e) {
    if (e instanceof EmailFailedError) {
      return NextResponse.json({ error: 'EMAIL_FAILED' }, { status: 502 })
    }
    console.error('[artitude/register] exception:', e instanceof Error ? e.message : 'unknown error')
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
