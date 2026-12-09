import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getDictionary, hasLocale, type Locale } from '@/lib/dictionaries'
import { isAutoCreationEnabled, listingContactEmail } from '@/lib/registration/config'
import Header from '@/components/layout/Header'
import Footer from '@/components/layout/Footer'
import VerifyListing from '@/components/registration/VerifyListing'

export const metadata: Metadata = {
  title: 'Artitude',
  robots: { index: false, follow: false },
}

// Le rendu ne déclenche rien : l'envoi du SMS et la saisie du code passent par des POST depuis le composant.
export default async function VerificationPage({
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
        <VerifyListing
          dict={dict.registration.verification}
          token={typeof token === 'string' ? token : ''}
          contactEmail={listingContactEmail()}
        />
      </main>
      <Footer dict={dict} lang={lang} />
    </>
  )
}
