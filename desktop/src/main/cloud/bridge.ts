import type { CloudAccount, CloudConflict, CloudStatus, LocalChange, SyncInfo, SyncTarget } from '@shared/cloud'
import type { SqliteCloudStore } from '../db/sqliteStore'
import type { RemoteApi } from './api'
import { CloudEngine, type EngineDeps, type Peer } from './engine'
import type { Realtime, RealtimeHandlers } from './realtime'

const TARGETS: SyncTarget[] = ['cloud', 'folder']
const other = (t: SyncTarget): SyncTarget => (t === 'cloud' ? 'folder' : 'cloud')
/** Which state wins when the two sides of a diagram differ: the one the person most needs to hear about. */
const RANK: Record<SyncInfo['state'], number> = { synced: 0, saving: 1, offline: 2, deleting: 3, error: 4, conflict: 5 }

export interface Destination { api: RemoteApi; makeRealtime: (h: RealtimeHandlers) => Realtime; account: () => CloudAccount }
export interface HubDeps {
  store: SqliteCloudStore
  cloud: Destination
  folder: Destination
  /** Whether each destination is set up on this computer (signed in / a folder chosen). */
  configured: (t: SyncTarget) => boolean
  ui: Omit<EngineDeps['ui'], 'mirrored'>
  debounceMs?: number
  retryMs?: number
}

/**
 * The cloud account and the shared folder, side by side. Each has its own engine, links and versions; a diagram the person syncs goes to
 * every destination set up here, and what arrives from one is passed on to the other. So a computer with both is the bridge between a
 * computer that only reaches the folder and the ones that only reach the cloud.
 */
export class SyncHub {
  readonly engines: Record<SyncTarget, CloudEngine>
  private lastApplied = new Map<string, SyncTarget>()

  constructor(private d: HubDeps) {
    const make = (t: SyncTarget): CloudEngine => {
      const o = other(t)
      const peer: Peer = {
        unloaded: (id) => this.engines[o].holdsUnloaded(id), // true even when signed out: that local copy is still empty
        unsent: (id) => d.configured(o) && this.engines[o].holdsUnsent(id),
        wanted: () => (d.configured(o) ? this.engines[o].syncedDiagrams() : [])
      }
      return new CloudEngine({
        store: t === 'cloud' ? d.store : d.store.as('folder'), ...d[t], peer, debounceMs: d.debounceMs, retryMs: d.retryMs,
        // a bridge needs the content to pass it on; the folder is close by, and the other computer may be off later
        eager: () => t === 'folder' || d.configured('folder'),
        ui: {
          status: () => d.ui.status(this.status()),
          applied: (id, force) => { this.lastApplied.set(id, t); d.ui.applied(id, force) },
          listChanged: () => d.ui.listChanged(),
          mirrored: (c) => { if (d.configured(o)) this.engines[o].onPeerChange(c) }
        }
      })
    }
    this.engines = { cloud: make('cloud'), folder: make('folder') }
  }

  private active(): CloudEngine[] { return TARGETS.filter((t) => this.d.configured(t)).map((t) => this.engines[t]) }
  private both(): CloudEngine[] { return TARGETS.map((t) => this.engines[t]) }

  status(): CloudStatus {
    const cloud = this.engines.cloud.status(); const folder = this.engines.folder.status()
    const links: CloudStatus['links'] = { ...(this.d.configured('cloud') || !this.d.configured('folder') ? cloud.links : {}) }
    if (this.d.configured('folder')) for (const [id, f] of Object.entries(folder.links)) { const c = links[id]; if (!c || RANK[f.state] > RANK[c.state]) links[id] = f }
    return { conn: cloud.conn, folderConn: folder.conn, account: this.d.cloud.account(), links, conflicts: cloud.conflicts + folder.conflicts, notice: cloud.notice ?? folder.notice }
  }
  conflictList(): CloudConflict[] { return TARGETS.flatMap((t) => this.engines[t].conflictList().map((c) => ({ ...c, target: t }))) }

  onLocalChange(c: LocalChange): void { for (const e of this.both()) e.onLocalChange(c) }
  /** Syncs the diagrams to every destination. One that cannot be reached right now takes them when it comes back. */
  async enable(ids: string[]): Promise<{ linked: number }> {
    let linked: number | null = null; let failed: unknown = null
    for (const e of this.active()) {
      try { const r = await e.enable(ids); linked = Math.max(linked ?? 0, r.linked) } catch (err) { failed = err }
    }
    if (linked === null) throw failed ?? new Error('Sign in or choose a shared folder first.')
    return { linked }
  }
  async disable(ids: string[], deleteRemote: boolean): Promise<{ unlinked: number }> {
    let unlinked = 0
    for (const e of this.both()) unlinked = Math.max(unlinked, (await e.disable(ids, deleteRemote)).unlinked)
    return { unlinked }
  }
  async activate(id: string | null): Promise<void> { await Promise.all(this.both().map((e) => e.activate(id))) }
  async beforeOpen(id: string): Promise<void> { await Promise.all(this.both().map((e) => e.beforeOpen(id))) }
  async syncNow(): Promise<void> { await Promise.all(this.active().map((e) => e.syncNow())) }
  resolve(id: string, keep: 'mine' | 'cloud'): Promise<void> {
    const t = this.conflictList().find((c) => c.id === id)?.target ?? 'cloud'
    return this.engines[t].resolve(id, keep)
  }
  reportLocalEdit(id: string, doc: unknown): Promise<void> {
    return this.engines[this.lastApplied.get(id) ?? (this.d.configured('cloud') ? 'cloud' : 'folder')].reportLocalEdit(id, doc)
  }
  dispose(): void { for (const e of this.both()) e.dispose() }
}
