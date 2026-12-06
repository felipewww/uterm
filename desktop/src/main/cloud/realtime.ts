/** What the server pushes on the user channel: something was created, renamed, moved or deleted. */
export interface UserEvent { t: 'ev'; ch: 'user'; kind: 'created' | 'meta' | 'deleted'; id: string; resourceType: string; version: number; metaRev: number; by: string | null; name?: string }
/** What it pushes on the channel of the one open resource: a new version of the content. */
export interface ResourceEvent { t: 'ev'; ch: 'res'; id: string; version: number; by: string | null; content?: unknown; catchup?: boolean }

/** The connection the sync engine uses; tests replace it with a fake. */
export interface Realtime {
  start(): void
  stop(): void
  subUser(): void
  subResource(id: string, since: number): void
  unsubResource(): void
  readonly connected: boolean
  /** Look right now instead of waiting for the next time (only transports that have to look, like a shared folder, have it). */
  poke?(): void
}
export interface RealtimeHandlers {
  ready(): void
  down(): void
  user(e: UserEvent): void
  resource(e: ResourceEvent): void
  /** The server closed the socket because the token is no longer good: the owner decides whether to renew or sign out. */
  unauthorized(): void
}

type Sock = { send(d: string): void; close(code?: number): void; onopen: any; onmessage: any; onclose: any; onerror: any }

/**
 * One WebSocket per app instance, with at most two subscriptions on it: the user channel and the channel of the resource on screen.
 * It reconnects with a growing pause, and re-joins the same channels each time (the resource one from the version we already hold, so
 * what happened while we were away comes back as one catch-up event).
 */
export class RealtimeClient implements Realtime {
  private ws: Sock | null = null
  private wantUser = false
  private wantRes: { id: string; since: number } | null = null
  private timer: NodeJS.Timeout | null = null
  private pause = 1000
  private running = false
  private ready = false
  constructor(private url: () => string, private token: () => Promise<string>, private h: RealtimeHandlers, private make: (url: string) => Sock = (u) => new (globalThis as any).WebSocket(u)) {}

  get connected(): boolean { return this.ready }
  start(): void { if (this.running) return; this.running = true; this.connect() }
  stop(): void {
    this.running = false; this.ready = false
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    const w = this.ws; this.ws = null
    try { w?.close(1000) } catch { /* already closed */ }
  }
  subUser(): void { this.wantUser = true; this.out({ t: 'sub', ch: 'user' }) }
  subResource(id: string, since: number): void { this.wantRes = { id, since }; this.out({ t: 'sub', ch: 'res', id, since }) }
  unsubResource(): void { if (!this.wantRes) return; this.wantRes = null; this.out({ t: 'unsub', ch: 'res' }) }
  /** The version a reconnect should ask from; kept up to date by the engine as versions arrive. */
  setSince(id: string, since: number): void { if (this.wantRes?.id === id) this.wantRes.since = since }

  private out(o: unknown): void { if (this.ready && this.ws) { try { this.ws.send(JSON.stringify(o)) } catch { /* the close handler will reconnect */ } } }

  private connect(): void {
    if (!this.running) return
    let w: Sock
    try { w = this.make(this.url()) } catch { this.later(); return }
    this.ws = w
    w.onopen = () => { void this.token().then((t) => { if (this.ws === w) w.send(JSON.stringify({ t: 'hello', token: t })) }).catch(() => { try { w.close(4401) } catch { /* gone */ } }) }
    w.onmessage = (m: { data: unknown }) => {
      let f: any; try { f = JSON.parse(String(m.data)) } catch { return }
      if (f.t === 'ready') { this.ready = true; this.pause = 1000; if (this.wantUser) this.out({ t: 'sub', ch: 'user' }); if (this.wantRes) this.out({ t: 'sub', ch: 'res', id: this.wantRes.id, since: this.wantRes.since }); this.h.ready() }
      else if (f.t === 'ev' && f.ch === 'user') this.h.user(f)
      else if (f.t === 'ev' && f.ch === 'res') this.h.resource(f)
    }
    w.onerror = () => { /* the close event follows and does the work */ }
    w.onclose = (e: { code?: number }) => {
      if (this.ws !== w) return
      this.ws = null; const was = this.ready; this.ready = false
      if (was) this.h.down()
      if (e?.code === 4401) this.h.unauthorized()
      this.later()
    }
  }
  private later(): void {
    if (!this.running || this.timer) return
    this.timer = setTimeout(() => { this.timer = null; this.connect() }, this.pause)
    this.timer.unref?.()
    this.pause = Math.min(this.pause * 2, 30_000)
  }
}
