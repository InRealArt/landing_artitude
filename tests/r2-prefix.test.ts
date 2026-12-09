import { beforeEach, expect, test, vi } from 'vitest'

const send = vi.hoisted(() => vi.fn())
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn(function () {
    return { send }
  }),
  PutObjectCommand: vi.fn(),
  ListObjectsV2Command: vi.fn(function (input) {
    return { kind: 'list', input }
  }),
  DeleteObjectsCommand: vi.fn(function (input) {
    return { kind: 'delete', input }
  }),
}))

beforeEach(() => {
  for (const k of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME', 'R2_PUBLIC_URL']) vi.stubEnv(k, 'x')
  send.mockReset()
  vi.resetModules()
})

test('supprime tous les objets du préfixe, page par page', async () => {
  send
    .mockResolvedValueOnce({ Contents: [{ Key: 'a/1' }, { Key: 'a/2' }], IsTruncated: true, NextContinuationToken: 'n' })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ Contents: [{ Key: 'a/3' }], IsTruncated: false })
    .mockResolvedValueOnce({})
  const { deleteR2Prefix } = await import('@/lib/r2-client')
  await deleteR2Prefix('a/')
  const cmds = send.mock.calls.map((c) => c[0])
  expect(cmds[0].input.Prefix).toBe('a/')
  expect(cmds[2].input.ContinuationToken).toBe('n')
  const deleted = cmds.filter((c) => c.kind === 'delete').flatMap((c) => c.input.Delete.Objects.map((o: { Key: string }) => o.Key))
  expect(deleted).toEqual(['a/1', 'a/2', 'a/3'])
})

test('refuse un préfixe vide', async () => {
  const { deleteR2Prefix } = await import('@/lib/r2-client')
  await expect(deleteR2Prefix('')).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
})

test('DeleteObjects renvoie des Errors: la suppression échoue', async () => {
  send
    .mockResolvedValueOnce({ Contents: [{ Key: 'a/1' }], IsTruncated: false })
    .mockResolvedValueOnce({ Errors: [{ Key: 'a/1', Code: 'AccessDenied' }] })
  const { deleteR2Prefix } = await import('@/lib/r2-client')
  await expect(deleteR2Prefix('a/')).rejects.toThrow(/1/)
})

test('DeleteObjects avec Errors vide: succès', async () => {
  send
    .mockResolvedValueOnce({ Contents: [{ Key: 'a/1' }], IsTruncated: false })
    .mockResolvedValueOnce({ Errors: [] })
  const { deleteR2Prefix } = await import('@/lib/r2-client')
  await expect(deleteR2Prefix('a/')).resolves.toBeUndefined()
})

test('r2PrefixExists: true si au moins un objet, MaxKeys 1', async () => {
  send.mockResolvedValueOnce({ Contents: [{ Key: 'a/1' }], KeyCount: 1 })
  const { r2PrefixExists } = await import('@/lib/r2-client')
  await expect(r2PrefixExists('a/')).resolves.toBe(true)
  expect(send.mock.calls[0][0].input).toMatchObject({ Prefix: 'a/', MaxKeys: 1 })
})

test('r2PrefixExists: false si aucun objet', async () => {
  send.mockResolvedValueOnce({})
  const { r2PrefixExists } = await import('@/lib/r2-client')
  await expect(r2PrefixExists('a/')).resolves.toBe(false)
  send.mockResolvedValueOnce({ Contents: [] })
  await expect(r2PrefixExists('a/')).resolves.toBe(false)
})

test('r2PrefixExists: propage l erreur et refuse un préfixe vide', async () => {
  send.mockRejectedValueOnce(new Error('r2 down'))
  const { r2PrefixExists } = await import('@/lib/r2-client')
  await expect(r2PrefixExists('a/')).rejects.toThrow('r2 down')
  await expect(r2PrefixExists('')).rejects.toThrow()
})
