export type GoogleLocationCandidate = {
  title?: string
  storefrontAddress?: { addressLines?: string[]; postalCode?: string }
}

function normalizeTitle(title: string): string {
  return title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(l|le|la|les|the)\s+/, '')
}

function streetNumber(line: string): string | null {
  return line.match(/\d+/)?.[0] ?? null
}

export function isGoogleDuplicate(
  reg: { businessName: string; addressLine: string; postalCode: string },
  candidate: GoogleLocationCandidate,
): boolean {
  if (!candidate.title || normalizeTitle(candidate.title) !== normalizeTitle(reg.businessName)) return false
  const address = candidate.storefrontAddress
  if (!address || address.postalCode?.trim() !== reg.postalCode.trim()) return false
  const regNumber = streetNumber(reg.addressLine)
  const candNumber = streetNumber((address.addressLines ?? []).join(' '))
  return regNumber !== null && regNumber === candNumber
}
