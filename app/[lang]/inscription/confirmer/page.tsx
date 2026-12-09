import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getDictionary, hasLocale, type Locale } from '@/lib/dictionaries'
import { isAutoCreationEnabled } from '@/lib/registration/config'
import Header from '@/components/layout/Header'
import Footer from '@/components/layout/Footer'
import ConfirmRegistration from '@/components/registration/ConfirmRegistration'

export const metadata: Metadata = {
  title: 'Artitude',
  robots: { index: false, follow: false },
}

// Le rendu de cette page ne confirme rien : seule l'action du bouton (POST) le fait.
export default async function ConfirmPage({
  params,
  searchParams,
}: {
  params: Promise<{ lang: string }>
  searchParams: Promise<{ token?: string | string[] }>
}) {
  const { lang } = await params
  if (!hasLocale(lang)) redirect('/fr')
  if (!isAutoCreationEnabled()) notFound()

  const { token } = await searchParams
  const dict = await getDictionary(lang as Locale)

  return (
    <>
      <Header dict={dict} lang={lang} />
      <main className="bg-canvas text-inkBlack">
        <ConfirmRegistration dict={dict.registration.confirm} token={typeof token === 'string' ? token : ''} />
      </main>
      <Footer dict={dict} lang={lang} />
    </>
  )
}
