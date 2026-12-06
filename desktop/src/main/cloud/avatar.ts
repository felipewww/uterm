/**
 * The person's Google profile picture, fetched once by the main process and kept as a small data URL. The window never loads an image from
 * the internet (its CSP allows only its own files and data:), and nothing is asked of any host but Google's own image servers.
 */
const HOST = /^[a-z0-9-]+\.googleusercontent\.com$/i
const IMAGE_TYPE = /^image\/(png|jpeg|webp|gif)$/
const MAX_BYTES = 300_000
const TIMEOUT_MS = 8000

export async function fetchAvatar(raw: string | null | undefined, fetchFn: typeof fetch = fetch): Promise<string | null> {
  if (!raw) return null
  let url: URL
  try { url = new URL(raw) } catch { return null }
  if (url.protocol !== 'https:' || !HOST.test(url.hostname) || url.username || url.password) return null
  // Google serves any size by a suffix on the path; 128px is plenty for a 52px tile on a sharp screen
  url.pathname = url.pathname.replace(/=s\d+(-c)?$/, '=s128-c')
  try {
    const res = await fetchFn(url.toString(), { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' })
    if (!res.ok) return null
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (!IMAGE_TYPE.test(type)) return null
    const bytes = Buffer.from(await res.arrayBuffer())
    if (!bytes.length || bytes.length > MAX_BYTES) return null
    return `data:${type};base64,${bytes.toString('base64')}`
  } catch { return null }
}
