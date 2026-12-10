import { describe, expect, test, vi } from 'vitest'
import { compressPhotos, MAX_UPLOAD_PHOTO_SIZE, PhotoCompressionError, TOTAL_PHOTOS_BUDGET, type PhotoEncoder } from '@/lib/photo-compress'

const photo = (size: number, name = 'p.jpg', type = 'image/jpeg') => new File([new Uint8Array(size)], name, { type })
/** Encodeur factice : le poids dépend des dimensions et de la qualité, comme un vrai JPEG. */
const encoder: PhotoEncoder = async (_file, maxSide, quality) =>
  new Blob([new Uint8Array(Math.round(maxSide * maxSide * quality * 0.25))], { type: 'image/jpeg' })

describe('compressPhotos', () => {
  test('laisse intactes les photos déjà assez légères', async () => {
    const files = [photo(200_000), photo(300_000)]
    const encode = vi.fn(encoder)
    const out = await compressPhotos(files, encode)
    expect(out[0]).toBe(files[0])
    expect(out[1]).toBe(files[1])
    expect(encode).not.toHaveBeenCalled()
  })

  test('14 grosses photos tiennent dans le budget total, en JPEG renommé', async () => {
    const files = Array.from({ length: 14 }, (_, i) => photo(5_000_000, `atelier ${i}.PNG`, 'image/png'))
    const out = await compressPhotos(files, encoder)
    expect(out).toHaveLength(14)
    expect(out.reduce((sum, f) => sum + f.size, 0)).toBeLessThanOrEqual(TOTAL_PHOTOS_BUDGET)
    expect(out[3].name).toBe('atelier 3.jpg')
    expect(out[3].type).toBe('image/jpeg')
  })

  test('une photo seule ne dépasse jamais la limite par photo du serveur', async () => {
    const [out] = await compressPhotos([photo(8_000_000)], encoder)
    expect(out.size).toBeLessThanOrEqual(MAX_UPLOAD_PHOTO_SIZE)
  })

  test('signale la photo illisible', async () => {
    const encode: PhotoEncoder = async () => {
      throw new Error('decode')
    }
    const err = await compressPhotos([photo(1000), photo(5_000_000)], encode).catch((e) => e)
    expect(err).toBeInstanceOf(PhotoCompressionError)
    expect(err.index).toBe(1)
  })

  test('échoue plutôt que d\'envoyer une photo trop lourde', async () => {
    const encode: PhotoEncoder = async () => new Blob([new Uint8Array(3_000_000)])
    await expect(compressPhotos([photo(5_000_000)], encode)).rejects.toBeInstanceOf(PhotoCompressionError)
  })
})
