// Cross-origin access to /api/* for VFB's own sites.
//
// The chat API holds no session: no cookies, no credentials, and it is already
// callable by anything that is not a browser. CORS therefore protects nothing
// here; it only decides which web pages may call the API from script. Every
// VFB site is ours, so any https origin on virtualflybrain.org is allowed, which
// lets the viewer (v3, v3-dev, v2-dev, ...) embed the chat without a release
// per host.
//
// The origin is matched as a parsed URL, never by substring: a look-alike such
// as https://virtualflybrain.org.example.com or https://notvirtualflybrain.org
// must not pass. Access-Control-Allow-Credentials is deliberately never sent,
// so if the API ever gains cookies this allow-list does not expose them.

const VFB_DOMAIN = 'virtualflybrain.org'

export const CORS_ALLOW_METHODS = 'GET, POST, OPTIONS'
export const CORS_ALLOW_HEADERS = 'Content-Type'
export const CORS_MAX_AGE_SECONDS = 600

// Extra exact origins (comma separated), for local development of an embedding
// site, e.g. CORS_EXTRA_ORIGINS=http://localhost:8080
export function parseExtraOrigins (raw) {
  if (typeof raw !== 'string') return []
  return raw.split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean)
}

export function isAllowedOrigin (origin, extraOrigins = []) {
  if (typeof origin !== 'string' || origin === '' || origin === 'null') return false
  if (extraOrigins.includes(origin)) return true
  let url
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  // An Origin header is scheme://host[:port] and nothing else.
  if (url.origin !== origin) return false
  if (url.protocol !== 'https:') return false
  if (url.port !== '') return false
  const host = url.hostname.toLowerCase()
  return host === VFB_DOMAIN || host.endsWith('.' + VFB_DOMAIN)
}

// Headers to add to a response for this request's Origin, or null when the
// origin is absent or not allowed (same-origin requests carry no Origin on GET
// and need nothing).
export function corsHeadersFor (origin, extraOrigins = []) {
  if (!isAllowedOrigin(origin, extraOrigins)) return null
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
    'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
    'Access-Control-Max-Age': String(CORS_MAX_AGE_SECONDS),
    Vary: 'Origin'
  }
}

export function isApiPath (pathname) {
  return typeof pathname === 'string' && (pathname === '/api' || pathname.startsWith('/api/'))
}
