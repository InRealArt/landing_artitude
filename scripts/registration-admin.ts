/**
 * Sortie de NEEDS_REVIEW pour les inscriptions Artitude. Lit la base : à lancer par l'administrateur.
 *
 *   pnpm registration:admin list
 *   pnpm registration:admin retry <id> [--link-artist <n> | --new-artist] [--skip-duplicate-check]
 *   pnpm registration:admin close-verified <id> <url-maps-https>
 *   pnpm registration:admin reject <id> <motif>
 */
import { closeAsRejected, closeAsVerified, listNeedsReview, retryRegistration } from '../lib/registration/admin'

function usage(): never {
  console.error('Usage: registration:admin list | retry <id> [--link-artist <n> | --new-artist] [--skip-duplicate-check] | close-verified <id> <url> | reject <id> <motif>')
  process.exit(2)
}

async function main(): Promise<void> {
  const [command, id, ...rest] = process.argv.slice(2)
  switch (command) {
    case 'list': {
      const rows = await listNeedsReview()
      if (rows.length === 0) console.log('Aucune demande en NEEDS_REVIEW.')
      for (const r of rows) {
        console.log(
          [r.publicId, r.reviewReason ?? '-', r.businessName, r.locality, r.artitudeArtistId ? 'artiste:oui' : 'artiste:non', r.gmbLocationName ? 'fiche:oui' : 'fiche:non'].join(' | '),
        )
      }
      return
    }
    case 'retry': {
      if (!id) usage()
      const options: { linkArtistId?: number; forceNewArtist?: boolean; skipDuplicateCheck?: boolean } = {}
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '--new-artist') options.forceNewArtist = true
        else if (rest[i] === '--skip-duplicate-check') options.skipDuplicateCheck = true
        else if (rest[i] === '--link-artist') {
          const n = Number(rest[++i])
          if (!Number.isInteger(n) || n <= 0) usage()
          options.linkArtistId = n
        } else usage()
      }
      await retryRegistration(id, options)
      console.log('Relance effectuée.')
      return
    }
    case 'close-verified': {
      if (!id || !rest[0]) usage()
      await closeAsVerified(id, rest[0])
      console.log('Demande clôturée : VERIFIED.')
      return
    }
    case 'reject': {
      if (!id || rest.length === 0) usage()
      await closeAsRejected(id, rest.join(' '))
      console.log('Demande rejetée.')
      return
    }
    default:
      usage()
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : 'Erreur inconnue')
    process.exit(1)
  })
