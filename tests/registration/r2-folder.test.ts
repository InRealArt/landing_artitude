import { describe, expect, test, vi } from 'vitest'
import { chooseR2Folder, sanitizeFolderName, toTitleCase } from '@/lib/registration/r2-folder'

const PID = 'abcd1234-0000-4000-8000-000000000000'

describe('toTitleCase (identique à la route historique)', () => {
  test('casse et accents conservés', () => {
    expect(toTitleCase('jean dupont')).toBe('Jean Dupont')
    expect(toTitleCase('  JEAN   DUPONT ')).toBe('Jean Dupont')
    expect(toTitleCase('éloïse de la Fontaine')).toBe('Éloïse De La Fontaine')
  })
  test('trait d union: seule la première lettre du mot est en capitale', () => {
    expect(toTitleCase('jean-pierre ÉMILE-dupont')).toBe('Jean-pierre Émile-dupont')
  })
  test('caractères spéciaux retirés', () => {
    expect(toTitleCase("o'brien / x")).toBe('Obrien  X')
  })
})

describe('sanitizeFolderName', () => {
  test('retire / \\ et caractères de contrôle, sans toucher aux espaces', () => {
    expect(sanitizeFolderName('A/B\\C\x00\x1f  D \n E')).toBe('ABC  D  E')
  })
  test('vide', () => {
    expect(sanitizeFolderName('/\\')).toBe('')
  })
})

describe('chooseR2Folder', () => {
  const none = vi.fn(async () => false)
  test('nom libre', async () => {
    expect(await chooseR2Folder(PID, 'jean', 'dupont', none)).toBe('Jean Dupont')
  })
  test('collision sur ARTITUDE/ ou artists/: suffixe de 4 caractères', async () => {
    for (const taken of ['ARTITUDE/Jean Dupont/', 'artists/Jean Dupont/']) {
      const exists = vi.fn(async (p: string) => p === taken)
      expect(await chooseR2Folder(PID, 'jean', 'dupont', exists)).toBe('Jean Dupont (abcd)')
    }
  })
  test('double collision: 8 caractères', async () => {
    const exists = vi.fn(async (p: string) => p.includes('Jean Dupont/') || p.includes('Jean Dupont (abcd)/'))
    expect(await chooseR2Folder(PID, 'jean', 'dupont', exists)).toBe('Jean Dupont (abcd1234)')
  })
  test('nom vide après nettoyage: repli sur publicId', async () => {
    expect(await chooseR2Folder(PID, '///', '\\', none)).toBe(PID)
  })
  test('même dossier que la fonction historique (& et point final: espaces conservés tels quels)', async () => {
    // Copie verbatim de toTitleCase de app/api/gmb/create-location/route.ts
    const legacy = (name: string) =>
      name.trim().split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ').replace(/[^\p{L}\p{N} -]/gu, '')
    for (const [first, last] of [['jean &', 'marie'], ['jean', 'dupont .'], ['élodie', 'o\'brien-martin']]) {
      const legacyFolder = legacy(`${first} ${last}`)
      const asked: string[] = []
      const folder = await chooseR2Folder(PID, first, last, async (p) => { asked.push(p); return false })
      expect(folder).toBe(legacyFolder)
      expect(asked[0]).toBe(`ARTITUDE/${legacyFolder}/`)
    }
    expect(legacy('jean & marie')).toBe('Jean  Marie')
  })
  test('erreur R2 propagée', async () => {
    await expect(chooseR2Folder(PID, 'a', 'b', async () => { throw new Error('r2') })).rejects.toThrow('r2')
  })
})
