const LOCAL_HOST_SUFFIXES = ['.local', '.localhost', '.internal']
const DOMAIN_LABELS_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/
const PUBLIC_TLD_PATTERN = /\.(?:[a-z]{2,}|xn--[a-z0-9-]{2,})$/
function isIpv4Octet(part: string): boolean {
  return part !== '' && part.length <= 3 && /^\d+$/.test(part) && Number(part) <= 255
}

function embedsIpAddress(host: string): boolean {
  const parts = host.split(/[.-]/)
  for (let index = 0; index + 4 <= parts.length; index++) {
    if (parts.slice(index, index + 4).every(isIpv4Octet)) return true
  }
  return false
}

export function extractMatchableDirectoryHost(rawApiHost: string | undefined): string | null {
  if (!rawApiHost) return null
  const trimmed = rawApiHost.trim()
  if (!trimmed || /\s/.test(trimmed)) return null

  let parsed: URL
  try {
    parsed = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return null
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (!host || !host.includes('.') || host.includes(':') || host.startsWith('[')) return null
  if (/^[\d.]+$/.test(host) || embedsIpAddress(host)) return null
  if (LOCAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null
  if (!DOMAIN_LABELS_PATTERN.test(host) || !PUBLIC_TLD_PATTERN.test(host)) return null

  return host
}
