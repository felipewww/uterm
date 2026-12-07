import type { FolderRemote } from './folderRemote'
import type { Realtime, RealtimeHandlers } from './realtime'

type Snap = Awaited<ReturnType<FolderRemote['snapshot']>>

/**
 * What the WebSocket is to the cloud, for a shared folder: nothing pushes, so this looks. Every few seconds it checks the folder is there
 * (the link state: "ready" when it is, "down" when it is not, for instance a share that is not mounted), looks at the one diagram on screen,
 * and every half minute at the whole list. A change is reported the same way the socket would, so the engine does not know the difference.
 * How often it looks is the person's choice; with `manual` it only looks when asked, and otherwise reports the folder as down.
 */
export class FolderRealtime implements Realtime {
  private running = false
  private link: 'up' | 'down' | null = null
  private wantUser = false
  private res: { id: string; since: number } | null = null
  private snap: Snap | null = null
  private lastIndex = 0
  private timer: NodeJS.Timeout | null = null
  private busy = false
  private again = false

  constructor(private remote: FolderRemote, private h: RealtimeHandlers, private deviceId: () => string | null, private o: { checkMs?: number; indexMs?: number; manual?: boolean } = {}) {}

  get connected(): boolean { return this.link === 'up' }
  start(): void {
    if (this.running) return
    this.running = true
    if (this.o.manual) this.goDown(); else void this.tick()
  }
  stop(): void {
    this.running = false; this.link = null
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
  }
  subUser(): void { this.wantUser = true }
  subResource(id: string, since: number): void { this.res = { id, since } }
  unsubResource(): void { this.res = null }
  setSince(id: string, since: number): void { if (this.res?.id === id) this.res.since = Math.max(this.res.since, since) }
  /** "Sync now": look right away, at the list as well. */
  poke(): void {
    this.lastIndex = 0
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (this.busy) this.again = true; else void this.tick()
  }
  /** Manual mode: one look now (the list as well); resolves when it is done. */
  async check(): Promise<void> {
    this.lastIndex = 0
    while (this.busy) await new Promise((r) => setTimeout(r, 20))
    await this.tick()
  }
  /** Manual mode: done for now. */
  rest(): void { if (this.o.manual && this.running) this.goDown() }

  private schedule(): void {
    if (!this.running || this.timer || this.o.manual) return
    this.timer = setTimeout(() => { this.timer = null; void this.tick() }, this.o.checkMs ?? 3000)
    this.timer.unref?.()
  }

  private async tick(): Promise<void> {
    if (!this.running || this.busy) return
    this.busy = true
    try {
      try { await this.remote.probe() } catch { this.goDown(); return }
      if (!this.running) return
      if (this.link !== 'up') {
        // the picture of the list is taken before the engine reads it, so nothing that changes in between is lost
        try { this.snap = await this.remote.snapshot() } catch { this.goDown(); return }
        this.lastIndex = Date.now(); this.link = 'up'; this.h.ready()
      }
      try { await this.look() } catch { try { await this.remote.probe() } catch { this.goDown() } /* a file that could not be read right now: next time */ }
    } finally {
      this.busy = false
      if (this.again) { this.again = false; void this.tick() } else this.schedule()
    }
  }
  private goDown(): void { if (this.link !== 'down') { this.link = 'down'; this.h.down() } }

  private async look(): Promise<void> {
    if (this.res) {
      const { id } = this.res
      const it = await this.remote.peek(id)
      if (it && !it.deletedAt && it.version > this.res.since) {
        if (it.by && it.by === this.deviceId()) this.res.since = it.version // our own save: already known
        else {
          const full = await this.remote.get(id)
          if (this.res?.id === id) this.res.since = full.version
          this.h.resource({ t: 'ev', ch: 'res', id, version: full.version, by: it.by, content: full.content })
        }
      }
    }
    if (this.wantUser && Date.now() - this.lastIndex >= (this.o.indexMs ?? 30_000)) {
      this.lastIndex = Date.now()
      const next = await this.remote.snapshot(); const prev = this.snap
      this.snap = next
      if (prev) for (const [id, n] of next) {
        const p = prev.get(id)
        if (p?.sig === n.sig) continue
        this.h.user({ t: 'ev', ch: 'user', kind: n.deleted ? 'deleted' : p ? 'meta' : 'created', id, resourceType: n.type, version: n.version, metaRev: n.metaRev, by: null })
      }
    }
  }
}
