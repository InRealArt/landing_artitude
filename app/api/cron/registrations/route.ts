import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { isAutoCreationEnabled } from '@/lib/registration/config'
import { runDailySweep } from '@/lib/registration/sweep'

export const maxDuration = 300
export const dynamic = 'force-dynamic'

const digest = (s: string) => createHash('sha256').update(s).digest()

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const header = request.headers.get('authorization') ?? ''
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`))
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!isAutoCreationEnabled()) return NextResponse.json({ skipped: true })
  try {
    return NextResponse.json(await runDailySweep())
  } catch (err) {
    console.error('[registration-sweep] run failed:', err instanceof Error ? err.name : 'unknown error')
    return NextResponse.json({ error: 'Sweep failed' }, { status: 500 })
  }
}
