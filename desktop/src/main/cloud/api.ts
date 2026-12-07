import type { CloudDevice, CloudUser } from '@shared/cloud'

export type ResourceKind = 'folder' | 'diagram' | 'project' | 'document' | 'attachment' | 'task'
/** What the cloud API says about a resource (no content). */
export interface RemoteItem {
  id: string; type: ResourceKind; name: string; folderId: string | null; parentId: string | null; meta: Record<string, unknown>
  version: number; metaRev: number; createdAt: number; updatedAt: number; deletedAt: number | null; contentHash: string | null
}
export interface RemoteFull extends RemoteItem { content: unknown }
export interface CreateBody { id: string; type: ResourceKind; name: string; folderId?: string | null; parentId?: string | null; meta: Record<string, unknown>; content?: unknown }

/** The server answered with an error. `body` is what it said (a `version_conflict` carries the version it holds). */
export class CloudHttpError extends Error {
  constructor(readonly status: number, readonly body: Record<string, any>, message?: string) { super(message ?? body?.message ?? body?.error ?? `HTTP ${status}`) }
  get code(): string { return String(this.body?.error ?? '') }
}
/** The server could not be reached (or the answer never came): nothing is known about whether it saw the request. */
export class CloudNetworkError extends Error {}
/** The session ended (refresh token refused): sign in again. */
export class CloudAuthError extends Error {}

/** The calls the sync engine makes. The real one speaks HTTP; tests use an in-memory server. */
export interface RemoteApi {
  index(since?: number): Promise<{ items: RemoteItem[]; serverTime: number }>
  get(id: string): Promise<RemoteFull>
  create(b: CreateBody): Promise<RemoteItem>
  put(id: string, baseVersion: number, content: unknown): Promise<{ version: number }>
  patch(id: string, b: { name?: string; folderId?: string | null; parentId?: string | null; meta?: Record<string, unknown> }): Promise<RemoteItem>
  remove(id: string): Promise<void>
}

export interface Tokens { accessToken: string; refreshToken: string; expiresIn: number }
export interface TokenBackend {
  refreshToken(): string | null
  save(refresh: string): Promise<void>
  clear(): void
  /** Told when the session ended for good, so the interface can say "sign in again". */
  expired(): void
}

const TIMEOUT_MS = 15_000

/** Talks to the uTerm cloud API with a bearer token that renews itself (one refresh at a time, whatever the number of callers). */
export class HttpCloudApi implements RemoteApi {
  private access: { token: string; until: number } | null = null
  private refreshing: Promise<string> | null = null
  constructor(private baseUrl: () => string, private tokens: TokenBackend, private fetchFn: typeof fetch = fetch) {}

  setAccess(t: Tokens): void { this.access = { token: t.accessToken, until: Date.now() + t.expiresIn * 1000 - 30_000 } }
  forget(): void { this.access = null }

  private async raw(method: string, path: string, body?: unknown, auth?: string): Promise<Response> {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), TIMEOUT_MS)
    try {
      return await this.fetchFn(`${this.baseUrl()}${path}`, { method, signal: ctl.signal, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    } catch (e) { throw new CloudNetworkError((e as Error).name === 'AbortError' ? 'The cloud did not answer in time.' : `Could not reach the cloud: ${(e as Error).message}`) } finally { clearTimeout(t) }
  }
  private async json(res: Response): Promise<Record<string, any>> { try { return (await res.json()) as Record<string, any> } catch { return {} } }

  /** A fresh access token: the one in memory while it is valid, otherwise a new pair for the stored refresh token. */
  async token(): Promise<string> {
    if (this.access && this.access.until > Date.now()) return this.access.token
    return (this.refreshing ??= this.refresh().finally(() => { this.refreshing = null }))
  }
  private async refresh(): Promise<string> {
    const rt = this.tokens.refreshToken()
    if (!rt) throw new CloudAuthError('Not signed in.')
    const res = await this.raw('POST', '/v1/auth/refresh', { refreshToken: rt })
    if (res.status === 401 || res.status === 400) { this.access = null; this.tokens.clear(); this.tokens.expired(); throw new CloudAuthError('The session ended: sign in again.') }
    if (!res.ok) throw new CloudNetworkError(`The cloud refused to renew the session (${res.status}).`)
    const t = (await res.json()) as Tokens
    await this.tokens.save(t.refreshToken)
    this.setAccess(t)
    return t.accessToken
  }
  async call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.raw(method, path, body, await this.token())
      if (res.status === 401 && attempt === 0) { this.access = null; continue } // the token was cut short: renew once and retry
      if (res.status === 204) return undefined as T
      const b = await this.json(res)
      if (!res.ok) throw new CloudHttpError(res.status, b)
      return b as T
    }
  }

  index(since?: number) { return this.call<{ items: RemoteItem[]; serverTime: number }>('GET', `/v1/resources${since !== undefined ? `?since=${Math.max(0, Math.floor(since))}` : ''}`) }
  get(id: string) { return this.call<RemoteFull>('GET', `/v1/resources/${id}`) }
  create(b: CreateBody) { return this.call<RemoteItem>('POST', '/v1/resources', b) }
  put(id: string, baseVersion: number, content: unknown) { return this.call<{ version: number }>('PUT', `/v1/resources/${id}/content`, { baseVersion, content }) }
  patch(id: string, b: Parameters<RemoteApi['patch']>[1]) { return this.call<RemoteItem>('PATCH', `/v1/resources/${id}`, b) }
  async remove(id: string) { await this.call('DELETE', `/v1/resources/${id}`) }

  // ---- account
  me() { return this.call<{ user: CloudUser; deviceId: string }>('GET', '/v1/me') }
  devices() { return this.call<CloudDevice[]>('GET', '/v1/devices') }
  async removeDevice(id: string) { await this.call('DELETE', `/v1/devices/${id}`) }
  /** Ends this device's session on the server (best effort: leaving must work offline too). */
  async logout(): Promise<void> { try { await this.call('POST', '/v1/auth/logout') } catch { /* the local sign-out happens anyway */ } }
  /** Trades the code from the browser step for tokens. */
  async exchange(code: string, verifier: string): Promise<Tokens & { deviceId: string; user: CloudUser }> {
    const res = await this.raw('POST', '/v1/auth/token', { code, verifier })
    const b = await this.json(res)
    if (!res.ok) throw new CloudHttpError(res.status, b, 'The sign-in could not be completed. Try again.')
    this.setAccess(b as Tokens)
    return b as Tokens & { deviceId: string; user: CloudUser }
  }
}
