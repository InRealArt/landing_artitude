/**
 * Aperçu en lecture seule de ce que la carte lirait chez Google : fiches affichées et écartées.
 *   pnpm map:preview
 */
import { loadMapListings } from '../lib/gmb/map-cache'

loadMapListings()
  .then(({ shown, skipped }) => {
    console.log(`Affichées (${shown.length}), avant retrait des doublons avec le site :`)
    for (const s of shown) console.log(`  ${s.locationName} | ${s.location.title} | ${s.location.address}${s.location.imageUrl ? '' : ' | sans photo'}`)
    console.log(`\nÉcartées (${skipped.length}) :`)
    for (const s of skipped) console.log(`  ${s.locationName} | ${s.title} | ${s.reason}`)
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
