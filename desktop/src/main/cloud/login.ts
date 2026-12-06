import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { loginPage } from './loginPage'

export interface LoginDeps {
  apiUrl: string
  deviceName: string
  platform: string
  appVersion: string
  /** Opens a URL in the system browser. */
  open: (url: string) => Promise<void>
  /** Development only: sign in as this email without Google (the API must have it enabled). */
  devEmail?: string
  timeoutMs?: number
}
export interface LoginResult { code: string; verifier: string }

let active: { cancel: () => void } | null = null
export const cancelLogin = (): void => active?.cancel()

/**
 * Signs in through the system browser, the way desktop apps should (RFC 8252): the app listens on 127.0.0.1 on a random port, sends the
 * browser to the API (which sends it to Google), and receives a one-time code back on that port. The code is worthless without the PKCE
 * secret that only this process holds, so another program on the machine that sees it in the URL cannot use it.
 */
export async function browserLogin(d: LoginDeps): Promise<LoginResult> {
  active?.cancel()
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(16).toString('hex')
  let server!: Server
  const result = new Promise<string>((resolve, reject) => {
    const done = (fn: () => void) => { clearTimeout(timer); active = null; server.close(); fn() }
    const timer = setTimeout(() => done(() => reject(new Error('The sign-in took too long. Try again.'))), d.timeoutMs ?? 5 * 60_000)
    active = { cancel: () => done(() => reject(new Error('Sign-in cancelled.'))) }
    server = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (u.pathname !== '/callback') { res.writeHead(404).end(); return }
      const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Referrer-Policy': 'no-referrer' }
      if (u.searchParams.get('state') !== state) { res.writeHead(400, headers).end(loginPage('foreign')); return }
      const code = u.searchParams.get('code'); const err = u.searchParams.get('error')
      if (!code) { res.writeHead(200, headers).end(loginPage('cancelled')); done(() => reject(new Error(err === 'access_denied' ? 'Sign-in cancelled.' : 'The sign-in did not complete.'))); return }
      res.writeHead(200, headers).end(loginPage('ok'))
      done(() => resolve(code))
    })
    server.on('error', (e) => done(() => reject(e)))
  })
  // reject handlers attach below, so an early failure is never an unhandled rejection
  const guarded = result.catch((e) => { throw e })
  await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok) })
  const port = (server.address() as AddressInfo).port
  const q = new URLSearchParams({ challenge, port: String(port), state, device_name: d.deviceName.slice(0, 120), platform: d.platform.slice(0, 32), app_version: d.appVersion.slice(0, 32) })
  try {
    if (d.devEmail) { q.set('email', d.devEmail); await d.open(`${d.apiUrl}/v1/auth/dev/start?${q}`) } else await d.open(`${d.apiUrl}/v1/auth/google/start?${q}`)
  } catch (e) { active?.cancel(); await guarded.catch(() => undefined); throw e }
  return { code: await guarded, verifier }
}
