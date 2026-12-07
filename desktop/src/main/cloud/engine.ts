import { createHash, randomUUID } from 'node:crypto'
import type { CloudAccount, CloudConflict, CloudConn, CloudStatus, LocalChange, SyncInfo } from '@shared/cloud'
import { emptyDoc, subtree, type DiagramKind } from '@shared/diagrams'
import type { CloudLink, SqliteCloudStore } from '../db/sqliteStore'
import { CloudAuthError, CloudHttpError, type RemoteApi, type RemoteFull, type RemoteItem } from './api'
import type { Realtime, RealtimeHandlers, ResourceEvent, UserEvent } from './realtime'

const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
/** The one canonical text of a document: what is hashed here, sent to the server and compared. */
const norm = (json: string): string => JSON.stringify(JSON.parse(json))
const hashJson = (json: string): string => sha(norm(json))
const sleep = (ms: number): Promise<void> => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.() })
const message = (e: unknown): string => (e instanceof CloudHttpError ? (typeof e.body?.message === 'string' ? e.body.message : e.code || `HTTP ${e.status}`) : (e as Error).message)

/** The other destination of this computer, when it has two: what this engine has to know about it so that bridging loses nothing. */
export interface Peer {
  /** The local copy is still the empty placeholder: the other side has not fetched its content yet. */
  unloaded(id: string): boolean
  /** The other side has changes of this one it has not sent, or an open conflict. */
  unsent(id: string): boolean
  /** Diagrams the other side syncs, so this one should too. */
  wanted(): string[]
}

/** Another kind of synced thing riding on the same connection (projects and their documents). */
export interface EngineExtra {
  /** Something may have changed on the other side. */
  poke(): void
  /** The version held of this resource, or null when it is not one of these. */
  since(id: string): number | null
}

export interface EngineDeps {
  extra?: EngineExtra
  /** Fetch every synced diagram's content as it changes, not only when it is opened. */
  eager?: () => boolean
  peer?: Peer
  store: SqliteCloudStore
  api: RemoteApi
  makeRealtime: (h: RealtimeHandlers) => Realtime
  /** The signed-in account (the engine only reads the device id from it). */
  account: () => CloudAccount
  ui: {
    status(s: CloudStatus): void
    /** The cloud's version of a diagram was written into the local database: an open canvas should show it. `force` = the person chose it. */
    applied(id: string, force: boolean): void
    /** Diagrams or folders appeared, disappeared or changed in the local database. */
    listChanged(): void
    /** Something that arrived from this side was written here: the other destination has to take it. */
    mirrored?(c: LocalChange): void
  }
  /** Quiet time after the last edit before it is sent. */
  debounceMs?: number
  /** First pause before a failed upload is tried again (doubles each time, up to a minute). */
  retryMs?: number
}

/**
 * Keeps the diagrams the person chose in step with the cloud, and nothing else.
 *
 * The cloud (MySQL) is the truth for a synced diagram; the local database is its working copy and may lag behind until the diagram is
 * opened. Every link records the version it was last known at (`version`) and the hash of that content (`hash`): a local copy that no
 * longer matches the hash has edits the cloud has not confirmed. Nothing is ever overwritten silently in either direction: a save is
 * accepted by the server only against the version it was based on, and an incoming version is applied only over a clean local copy.
 * Anything else becomes a conflict that the person resolves.
 */
export class CloudEngine {
  private rt: Realtime | null = null
  private conn: CloudConn = 'signed-out'
  private active: string | null = null
  private notice: string | null = null
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private readonly metaTimers = new Map<string, NodeJS.Timeout>()
  private readonly retries = new Map<string, { t: NodeJS.Timeout; n: number }>()
  private readonly inflight = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  /** Ids whose save is on the wire right now. */
  private readonly sending = new Set<string>()
  private readonly hold = new Map<string, number>()
  private readonly fresh = new Map<string, number>()
  private readonly hashCache = new Map<string, { json: string; hash: string }>()
  private chain: Promise<unknown> = Promise.resolve()
  private statusTimer: NodeJS.Timeout | null = null
  private userTimer: NodeJS.Timeout | null = null
  private lastIndexTime: number | null = null

  constructor(private d: EngineDeps) {}
  private get debounce(): number { return this.d.debounceMs ?? 1000 }
  private get online(): boolean { return this.conn === 'online' }
  isOnline(): boolean { return this.online }
  notify(text: string): void { this.say(text) }

  // ================= lifecycle =================
  /** Connects (the person is signed in). */
  begin(): void {
    if (this.rt) return
    this.conn = 'connecting'
    this.rt = this.d.makeRealtime({
      ready: () => {
        this.conn = 'online'; this.rt!.subUser()
        const l = this.active ? this.d.store.link(this.active) : null
        if (this.active && l?.kind === 'diagram') this.rt!.subResource(this.active, l.version)
        const held = this.active && !l ? this.d.extra?.since(this.active) : null
        if (held != null) this.rt!.subResource(this.active!, held)
        this.changed(); void this.run(() => this.afterConnect()).catch(() => undefined)
      },
      down: () => { this.conn = 'offline'; this.changed() },
      user: (e) => this.onUserEvent(e),
      resource: (e) => { void this.run(() => this.onResourceEvent(e)).catch(() => undefined) },
      unauthorized: () => { /* the next connect asks for a token; if the session is gone, `expired` follows */ }
    })
    this.rt.start(); this.changed()
  }
  /** Leaves the cloud (sign-out, or the session ended). Local data and links stay; nothing more is sent. */
  stop(conn: CloudConn = 'signed-out'): void {
    this.rt?.stop(); this.rt = null; this.conn = conn
    for (const m of [this.timers, this.metaTimers]) { for (const t of m.values()) clearTimeout(t); m.clear() }
    for (const r of this.retries.values()) clearTimeout(r.t)
    this.retries.clear(); this.fresh.clear(); this.lastIndexTime = null
    if (this.userTimer) { clearTimeout(this.userTimer); this.userTimer = null }
    this.changed()
  }
  dispose(): void { this.stop(); if (this.statusTimer) clearTimeout(this.statusTimer) }

  // ================= status =================
  private dirty(l: CloudLink): boolean {
    if (l.kind !== 'diagram' || !l.loaded) return false
    const row = this.d.store.diagram(l.id)
    if (!row) return false
    // keyed by the text itself, not by a timestamp: two saves in the same millisecond must not share a hash
    const cached = this.hashCache.get(l.id)
    if (cached && cached.json === row.json) return cached.hash !== l.hash
    const h = hashJson(row.json); this.hashCache.set(l.id, { json: row.json, hash: h })
    return h !== l.hash
  }
  private infoOf(l: CloudLink): SyncInfo {
    if (l.state === 'conflict') return { state: 'conflict', version: l.version }
    if (l.state === 'deleting') return { state: 'deleting', version: l.version }
    if (l.state === 'error') return { state: 'error', version: l.version, error: l.error ?? 'It could not be saved to the cloud.' }
    if (this.timers.has(l.id) || this.sending.has(l.id) || l.metaDirty || this.dirty(l)) return { state: this.online ? 'saving' : 'offline', version: l.version }
    return { state: 'synced', version: l.version }
  }
  status(): CloudStatus {
    const links: CloudStatus['links'] = {}
    for (const l of this.d.store.links()) links[l.id] = { ...this.infoOf(l), kind: l.kind }
    return { conn: this.conn, folderConn: 'signed-out', account: this.d.account(), links, conflicts: this.d.store.conflicts().length, notice: this.notice }
  }
  private changed(): void {
    if (this.statusTimer) return
    this.statusTimer = setTimeout(() => { this.statusTimer = null; this.d.ui.status(this.status()) }, 30)
    this.statusTimer.unref?.()
  }
  private say(text: string | null): void { this.notice = text; this.changed() }
  conflictList(): CloudConflict[] {
    return this.d.store.conflicts().flatMap((c) => { const r = this.d.store.diagram(c.id); return r ? [{ id: c.id, name: r.meta.name, kind: r.meta.kind, remoteVersion: c.remoteVersion, since: c.createdAt }] : [] })
  }

  /** One thing at a time that changes links or local documents; a failure does not stop the next one. */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn)
    this.chain = p.catch(() => undefined)
    return p
  }

  // ================= bridging two destinations =================
  holdsUnloaded(id: string): boolean { const l = this.d.store.link(id); return !!l && l.kind === 'diagram' && !l.loaded }
  holdsUnsent(id: string): boolean { const l = this.d.store.link(id); return !!l && (l.state === 'conflict' || l.metaDirty || this.dirty(l)) }
  syncedDiagrams(): string[] { return this.d.store.links().filter((l) => l.kind === 'diagram' && l.loaded && l.state !== 'deleting').map((l) => l.id) }
  /** The other destination wrote something here. It counts as a change made on this computer. */
  onPeerChange(c: LocalChange): void {
    const s = this.d.store; const l = s.link(c.id)
    if (c.kind === 'diagram' && c.op === 'save') {
      if (!l) { if (this.online && !this.ignored().has(c.id)) void this.run(() => this.linkDiagrams([c.id])).catch((e) => this.say(`Syncing failed: ${message(e)}`)); return }
      // never fetched from this side: compare on the first save, so neither copy replaces the other unseen
      if (!l.loaded) s.putLink({ id: c.id, kind: l.kind, loaded: true, version: 0, hash: null })
    }
    this.onLocalChange(c)
  }

  // ================= local changes =================
  onLocalChange(c: LocalChange): void {
    const s = this.d.store
    const l = s.link(c.id)
    if (c.kind === 'diagram') {
      if (c.op === 'save') { if (l && l.state !== 'deleting') this.scheduleUpload(c.id) }
      else if (c.op === 'meta') { if (l && l.state !== 'deleting') this.scheduleMeta(c.id) }
      else if (c.op === 'remove') { if (l) { s.putLink({ id: c.id, kind: l.kind, state: 'deleting' }); s.removeConflict(c.id); this.clearTimers(c.id); void this.run(() => this.deleteRemote(c.id)).catch(() => undefined) } }
      else if (c.op === 'create') {
        // a zoom of a synced diagram is part of it
        const d = s.diagram(c.id)
        if (d?.meta.parentId && s.link(d.meta.parentId) && !l) void this.run(() => this.linkDiagrams([c.id])).catch((e) => this.say(`A new zoom could not be synced: ${message(e)}`))
      }
    } else if (l) {
      if (c.op === 'meta') this.scheduleMeta(c.id)
      else if (c.op === 'remove') { s.putLink({ id: c.id, kind: l.kind, state: 'deleting' }); void this.run(() => this.deleteRemote(c.id)).catch(() => undefined) }
    }
    this.changed()
  }
  private clearTimers(id: string): void {
    for (const m of [this.timers, this.metaTimers]) { const t = m.get(id); if (t) { clearTimeout(t); m.delete(id) } }
    const r = this.retries.get(id); if (r) { clearTimeout(r.t); this.retries.delete(id) }
  }

  // ================= uploading content =================
  private scheduleUpload(id: string, ms = this.debounce): void {
    const old = this.timers.get(id); if (old) clearTimeout(old)
    const t = setTimeout(() => { this.timers.delete(id); void this.upload(id) }, ms); t.unref?.()
    this.timers.set(id, t); this.changed()
  }
  private async upload(id: string): Promise<void> {
    if (this.inflight.has(id)) { this.again.add(id); return }
    const run = this.uploadOnce(id).catch((e) => { this.say(`Syncing failed: ${message(e)}`) }).finally(() => { this.inflight.delete(id); this.changed() })
    this.inflight.set(id, run); this.changed()
    await run
    if (this.again.delete(id)) this.scheduleUpload(id)
  }
  private retryLater(id: string): void {
    const cur = this.retries.get(id); if (cur) clearTimeout(cur.t)
    const n = (cur?.n ?? 0) + 1
    const t = setTimeout(() => { this.retries.delete(id); this.scheduleUpload(id, 0) }, Math.min((this.d.retryMs ?? 3000) * 2 ** (n - 1), 60_000)); t.unref?.()
    this.retries.set(id, { t, n })
  }
  private async uploadOnce(id: string): Promise<void> {
    const s = this.d.store
    const l = s.link(id); const row = s.diagram(id)
    if (!l || !row || l.state === 'conflict' || l.state === 'deleting' || !l.loaded) return
    if (sha(norm(row.json)) === l.hash) { if (l.state === 'error') s.putLink({ id, kind: l.kind, state: 'synced', error: null }); return } // nothing to send
    const wait = (this.hold.get(id) ?? 0) - Date.now()
    if (wait > 0) await sleep(wait)
    if (!this.online) { this.retryLater(id); return }
    // read again after the wait: the local copy may have moved, or a conflict may have been recorded meanwhile
    const cur = s.link(id); const now = s.diagram(id)
    if (!cur || !now || cur.state === 'conflict' || cur.state === 'deleting') return
    const json = norm(now.json); const h = sha(json)
    if (h === cur.hash) { if (cur.state === 'error') s.putLink({ id, kind: cur.kind, state: 'synced', error: null }); return }
    this.sending.add(id)
    try {
      const r = await this.d.api.put(id, cur.version, JSON.parse(json))
      s.putLink({ id, kind: 'diagram', version: r.version, hash: h, state: 'synced', error: null }); this.retries.delete(id)
      if (this.notice?.startsWith('Syncing failed')) this.say(null)
    } catch (e) {
      if (e instanceof CloudHttpError) {
        if (e.status === 409 && e.code === 'version_conflict') return void (await this.onVersionConflict(id, json, h))
        if (e.status === 404 || e.status === 410) return void (await this.remoteGone(id))
        s.putLink({ id, kind: 'diagram', state: 'error', error: message(e) }); return // the document itself was refused (too large, invalid)
      }
      if (e instanceof CloudAuthError) return
      this.retryLater(id) // the cloud could not be reached: the edit stays local and pending, never "synced"
    } finally { this.sending.delete(id) }
  }
  /** The server holds a version this save was not based on. Same content (a retry whose answer was lost) is fine; anything else is a conflict. */
  private async onVersionConflict(id: string, localJson: string, localHash: string): Promise<void> {
    const r = await this.d.api.get(id)
    const remoteJson = JSON.stringify(r.content)
    if (hashJson(remoteJson) === localHash) { this.d.store.putLink({ id, kind: 'diagram', version: r.version, hash: localHash, state: 'synced', error: null }); return }
    this.recordConflict(id, r.version, remoteJson, localJson)
  }
  private recordConflict(id: string, remoteVersion: number, remoteDoc: string, localDoc: string): void {
    const s = this.d.store; const l = s.link(id)
    s.putConflict({ id, remoteVersion, remoteDoc, localDoc, createdAt: Date.now() })
    if (l) s.putLink({ id, kind: l.kind, state: 'conflict' })
    const name = s.diagram(id)?.meta.name ?? 'A diagram'
    this.say(`“${name}” was changed on another device while you also edited it. Your version is kept here until you choose.`)
  }
  /** Sends what is pending for the diagram on screen before another one takes its place. */
  private async flushNow(id: string): Promise<void> {
    const t = this.timers.get(id); if (t) { clearTimeout(t); this.timers.delete(id) }
    const l = this.d.store.link(id)
    if (!l || !this.online) return
    const pending = this.inflight.get(id); if (pending) await Promise.race([pending, sleep(8000)])
    const cur = this.d.store.link(id)
    if (cur && this.dirty(cur) && cur.state !== 'conflict') await Promise.race([this.upload(id), sleep(8000)])
  }

  // ================= metadata =================
  private scheduleMeta(id: string): void {
    const l = this.d.store.link(id); if (!l) return
    this.d.store.putLink({ id, kind: l.kind, metaDirty: true })
    const old = this.metaTimers.get(id); if (old) clearTimeout(old)
    const t = setTimeout(() => { this.metaTimers.delete(id); void this.run(() => this.pushMeta(id)).catch(() => undefined) }, 400); t.unref?.()
    this.metaTimers.set(id, t); this.changed()
  }
  private async pushMeta(id: string): Promise<void> {
    const s = this.d.store; const l = s.link(id)
    if (!l || !l.metaDirty || l.state === 'deleting' || !this.online) return
    try {
      let body: Parameters<RemoteApi['patch']>[1]
      if (l.kind === 'diagram') {
        const row = s.diagram(id); if (!row) return
        await this.ensureFolders(row.meta.folderId)
        body = { name: row.meta.name, folderId: row.meta.folderId, parentId: row.meta.parentId, meta: { kind: row.meta.kind, parentNodeId: row.meta.parentNodeId } }
      } else {
        const f = s.folder(id); if (!f) return
        await this.ensureFolders(f.parentId)
        body = { name: f.name, folderId: f.parentId }
      }
      const r = await this.d.api.patch(id, body)
      s.putLink({ id, kind: l.kind, metaRev: r.metaRev, metaDirty: false })
    } catch (e) {
      if (e instanceof CloudHttpError) { if (e.status === 404 || e.status === 410) return void (await this.remoteGone(id)); s.putLink({ id, kind: l.kind, metaDirty: false, error: message(e) }); this.say(`A change could not be synced: ${message(e)}`) }
      // otherwise the cloud could not be reached: it stays marked and goes out when the connection is back
    }
    this.changed()
  }
  /** A synced diagram needs its folders in the cloud too: the folders above it are created there on demand. */
  private async ensureFolders(folderId: string | null): Promise<void> {
    const chain: string[] = []
    for (let at = folderId, guard = 0; at && guard < 100 && !this.d.store.link(at); guard++) { chain.push(at); at = this.d.store.folder(at)?.parentId ?? null }
    for (const id of chain.reverse()) await this.createRemoteFolder(id)
  }

  // ================= deleting =================
  private async deleteRemote(id: string): Promise<void> {
    const s = this.d.store; const l = s.link(id)
    if (!l || l.state !== 'deleting') return
    if (!this.online) return // stays marked; the connection coming back sends it
    try { await this.d.api.remove(id); s.removeLink(id) } catch (e) {
      if (e instanceof CloudHttpError && (e.status === 404 || e.status === 410)) { s.removeLink(id); return }
      if (e instanceof CloudHttpError) { s.putLink({ id, kind: l.kind, error: message(e) }); this.say(`Removing it from the cloud failed: ${message(e)}`) }
    } finally { this.changed() }
  }
  /** The cloud no longer has it (another device removed it). Untouched local copies go too; ones with unsent edits are kept, unlinked. */
  private async remoteGone(id: string): Promise<void> {
    const s = this.d.store; const l = s.link(id)
    if (!l) return
    if (l.kind === 'folder') { s.deleteFolderRow(id); s.removeLink(id); this.d.ui.mirrored?.({ kind: 'folder', op: 'remove', id }); this.d.ui.listChanged(); return }
    const row = s.diagram(id)
    this.clearTimers(id)
    if (row && (this.dirty(l) || this.d.peer?.unsent(id))) {
      this.say(`“${row.meta.name}” was removed by another device. It stays on this computer, no longer synced from there.`); s.removeLink(id)
      if (this.d.peer) this.setIgnored(this.ignored().add(id))
      return
    }
    if (row) s.deleteDiagramRow(id)
    s.removeLink(id); if (row) this.d.ui.mirrored?.({ kind: 'diagram', op: 'remove', id }); this.d.ui.listChanged()
  }

  // ================= index (what exists) =================
  private onUserEvent(_e: UserEvent): void {
    if (this.userTimer) return
    this.userTimer = setTimeout(() => { this.userTimer = null; void this.run(() => this.reconcileIndex(false)).catch(() => undefined) }, 250)
    this.userTimer.unref?.()
  }
  private async afterConnect(): Promise<void> {
    await this.reconcileIndex(true)
    await this.flushPending()
  }
  private ignored(): Set<string> { try { return new Set(JSON.parse(this.d.store.getState('ignored') ?? '[]') as string[]) } catch { return new Set() } }
  private setIgnored(s: Set<string>): void { this.d.store.setState('ignored', s.size ? JSON.stringify([...s]) : null) }

  /** Brings the local list of synced diagrams and folders in line with the cloud's: new ones appear (empty until opened), renames and moves apply, removals apply. */
  async reconcileIndex(full: boolean): Promise<void> {
    if (!this.online) return
    const s = this.d.store
    const r = await this.d.api.index(full || this.lastIndexTime === null ? undefined : this.lastIndexTime - 5000)
    this.lastIndexTime = r.serverTime
    const ignored = this.ignored()
    let listChanged = false; let adopted = false
    // what was removed
    for (const it of r.items.filter((i) => i.deletedAt)) {
      const l = s.link(it.id)
      if (!l || l.state === 'deleting') continue
      await this.remoteGone(it.id); listChanged = true
    }
    const alive = r.items.filter((i) => !i.deletedAt)
    // linked here but gone from this computer (removed while signed out): the removal goes to the cloud
    if (full) for (const l of s.links()) {
      const here = l.kind === 'folder' ? s.folder(l.id) : s.diagram(l.id)
      if (!here && l.state !== 'deleting') { s.putLink({ id: l.id, kind: l.kind, state: 'deleting' }); void this.run(() => this.deleteRemote(l.id)).catch(() => undefined) }
    }
    // new and changed: folders first, then diagrams, parents before the things inside them
    const pending = alive.filter((i) => !ignored.has(i.id))
    for (const kind of ['folder', 'diagram'] as const) {
      const todo = pending.filter((i) => i.type === kind)
      for (let progress = true; todo.length && progress;) {
        progress = false
        for (let k = todo.length - 1; k >= 0; k--) {
          const it = todo[k]!
          const parentOk = (!it.folderId || !!s.folder(it.folderId)) && (!it.parentId || !!s.diagram(it.parentId))
          if (!parentOk && !s.link(it.id)) continue
          if (this.takeRemote(it)) adopted = true
          todo.splice(k, 1); progress = true; listChanged = true
        }
      }
    }
    if (this.d.eager?.()) for (const it of pending) {
      const l = s.link(it.id)
      if (it.type === 'diagram' && l && l.state !== 'deleting' && (!l.loaded || it.version > l.version)) await this.refresh(it.id, true).catch(() => undefined)
    }
    if (listChanged) this.d.ui.listChanged()
    if (adopted) void this.run(() => this.flushPending()).catch(() => undefined)
    this.d.extra?.poke()
    this.changed()
  }
  /** Returns true when it linked a copy that already existed here (see below), so the caller sends what has to be compared. */
  private takeRemote(it: RemoteItem): boolean {
    const s = this.d.store; const l = s.link(it.id)
    if (!l) {
      // Already here but not linked (it was synced before, then unlinked, or the folder was chosen again): what is here is never replaced.
      // A diagram is linked as loaded with no known version, so its first save meets the other copy's version and the usual rules apply:
      // same content is just linked, different content becomes a conflict the person resolves.
      if (it.type === 'folder' && s.folder(it.id)) { s.putLink({ id: it.id, kind: 'folder', version: 0, hash: null, metaRev: it.metaRev }); return false }
      if (it.type === 'diagram' && s.diagram(it.id)) { const empty = !!this.d.peer?.unloaded(it.id); s.putLink({ id: it.id, kind: 'diagram', version: 0, hash: null, metaRev: it.metaRev, loaded: !empty }); return !empty }
      if (it.type === 'folder') { s.applyRemoteFolder(it.id, { name: it.name, parentId: it.folderId, createdAt: it.createdAt }); s.putLink({ id: it.id, kind: 'folder', version: 0, hash: null, metaRev: it.metaRev }) }
      else {
        const kind: DiagramKind = it.meta.kind === 'er' ? 'er' : 'flow'
        s.applyRemoteDiagram(it.id, { meta: { name: it.name, kind, folderId: it.folderId, parentId: it.parentId, parentNodeId: typeof it.meta.parentNodeId === 'string' ? it.meta.parentNodeId : null }, json: JSON.stringify(emptyDoc(kind)), createdAt: it.createdAt })
        s.putLink({ id: it.id, kind: 'diagram', version: 0, hash: null, metaRev: it.metaRev, loaded: false })
      }
      return false
    }
    if (it.metaRev > l.metaRev && !l.metaDirty && l.state !== 'deleting') {
      if (it.type === 'folder') s.applyRemoteFolder(it.id, { name: it.name, parentId: it.folderId, createdAt: it.createdAt })
      else s.applyRemoteDiagramMeta(it.id, { name: it.name, folderId: it.folderId, parentId: it.parentId })
      s.putLink({ id: it.id, kind: l.kind, metaRev: it.metaRev })
      this.d.ui.mirrored?.({ kind: l.kind, op: 'meta', id: it.id })
    }
    return false
  }

  // ================= content (the diagram on screen) =================
  /** The person opened a diagram (or left the module: null). Sends what is pending for the previous one, then joins the new one's channel. */
  activate(id: string | null): Promise<void> {
    return this.run(async () => {
      const prev = this.active
      if (prev && prev !== id) { await this.flushNow(prev); this.rt?.unsubResource() }
      this.active = id
      const l = id ? this.d.store.link(id) : null
      const held = id && !l ? this.d.extra?.since(id) : null
      if (held != null && this.online) { this.d.extra!.poke(); this.rt?.subResource(id!, held); return }
      if (!id || !l || l.kind !== 'diagram' || !this.online) return
      await this.refresh(id, false).catch(() => undefined)
      const cur = this.d.store.link(id)
      if (cur && this.active === id) this.rt?.subResource(id, cur.version)
    })
  }
  /** Before a diagram is read for the canvas: the freshest version the cloud has, if it can be reached quickly. */
  async beforeOpen(id: string): Promise<void> {
    const l = this.d.store.link(id)
    if (!l || l.kind !== 'diagram' || !this.online) return
    if (Date.now() - (this.fresh.get(id) ?? 0) < 2000) return
    await Promise.race([this.run(() => this.refresh(id, false)).catch(() => undefined), sleep(4000)])
  }
  private async refresh(id: string, notify: boolean): Promise<void> {
    if (!this.online) return
    const l = this.d.store.link(id)
    if (!l || l.kind !== 'diagram' || l.state === 'deleting') return
    let r: RemoteFull
    try { r = await this.d.api.get(id) } catch (e) { if (e instanceof CloudHttpError && (e.status === 404 || e.status === 410)) return void (await this.remoteGone(id)); throw e }
    this.fresh.set(id, Date.now())
    this.integrate(id, { version: r.version, metaRev: r.metaRev, content: r.content }, notify)
  }
  private async onResourceEvent(e: ResourceEvent): Promise<void> {
    const l = this.d.store.link(e.id)
    if (!l) { const held = this.d.extra?.since(e.id); if (held != null && e.version > held) this.d.extra!.poke(); return }
    if (l.kind !== 'diagram' || e.version <= l.version) return
    if (e.by && e.by === this.d.account().deviceId) return // our own save, already recorded from its answer
    if (e.content !== undefined) this.integrate(e.id, { version: e.version, metaRev: l.metaRev, content: e.content }, true)
    else await this.refresh(e.id, true)
  }
  /** A newer version of the content arrived. Over an untouched local copy it is applied; over unsent edits it becomes a conflict. */
  private integrate(id: string, r: { version: number; metaRev: number; content: unknown }, notify: boolean): void {
    const s = this.d.store; const l = s.link(id); const row = s.diagram(id)
    if (!l || !row || l.state === 'deleting') return
    if (r.version <= l.version && l.loaded) return
    const remoteJson = JSON.stringify(r.content)
    if (l.state === 'conflict') { const c = s.conflict(id); if (c) s.putConflict({ ...c, remoteVersion: r.version, remoteDoc: remoteJson }); return }
    const same = l.loaded && hashJson(row.json) === hashJson(remoteJson)
    if (!same && this.dirty(l)) { this.recordConflict(id, r.version, remoteJson, row.json); return }
    s.applyRemoteDoc(id, remoteJson)
    s.putLink({ id, kind: 'diagram', version: r.version, hash: hashJson(remoteJson), metaRev: Math.max(l.metaRev, r.metaRev), loaded: true, state: 'synced', error: null })
    this.hold.set(id, Date.now() + 1500) // an edit made on top of this moment waits, so the canvas can report it first
    if (this.rt && 'setSince' in this.rt) (this.rt as { setSince(id: string, v: number): void }).setSince(id, r.version)
    if (!same) { this.d.ui.mirrored?.({ kind: 'diagram', op: 'save', id }); if (notify) this.d.ui.applied(id, false) }
    else if (!l.hash) this.d.ui.mirrored?.({ kind: 'diagram', op: 'save', id })
    this.changed()
  }
  /** The canvas had edits of its own when the cloud's version came in: keep them as a conflict instead of letting either side win. */
  reportLocalEdit(id: string, doc: unknown): Promise<void> {
    return this.run(async () => {
      const s = this.d.store; const l = s.link(id); const row = s.diagram(id)
      if (!l || !row) return
      const localJson = JSON.stringify(doc)
      const remoteJson = row.json // what was just applied
      s.applyRemoteDoc(id, localJson) // the local row holds the person's version again
      this.clearTimers(id)
      this.recordConflict(id, l.version, remoteJson, localJson)
      this.d.ui.mirrored?.({ kind: 'diagram', op: 'save', id })
      this.d.ui.applied(id, false)
    })
  }

  // ================= linking (opt in) =================
  /** Puts the diagrams (with their zooms, the diagram they hang from, and the folders above) in the cloud and keeps them in step. */
  enable(ids: string[]): Promise<{ linked: number }> {
    return this.run(async () => {
      if (!this.online) throw new Error('Connect to the cloud first.')
      const s = this.d.store; const all = s.diagrams()
      const want = new Map<string, true>()
      for (const id of ids) {
        for (let at = all.find((d) => d.id === id); at; at = at.parentId ? all.find((d) => d.id === at!.parentId) : undefined) want.set(at.id, true) // what it hangs from
        for (const d of subtree(id, all)) want.set(d.id, true) // its zooms
      }
      const ig = this.ignored(); for (const id of want.keys()) ig.delete(id); this.setIgnored(ig)
      return { linked: await this.linkDiagrams([...want.keys()]) }
    })
  }
  private async linkDiagrams(ids: string[]): Promise<number> {
    const s = this.d.store; const all = s.diagrams()
    const depth = (d: { parentId: string | null }): number => { let n = 0; for (let at: { parentId: string | null } | undefined = d; at?.parentId && n < 50; n++) at = all.find((x) => x.id === at!.parentId); return n }
    const todo = ids.map((id) => all.find((d) => d.id === id)).filter((d): d is NonNullable<typeof d> => !!d).sort((a, b) => depth(a) - depth(b))
    let n = 0
    for (const d of todo) { if (this.d.peer?.unloaded(d.id)) continue; await this.ensureFolders(d.folderId); if (!s.link(d.id)) { await this.createRemoteDiagram(d.id); n++ } }
    this.changed()
    return n
  }
  private async createRemoteFolder(id: string): Promise<void> {
    const s = this.d.store; const f = s.folder(id); if (!f || s.link(id)) return
    try {
      const r = await this.d.api.create({ id, type: 'folder', name: f.name, folderId: f.parentId, meta: { scope: 'diagrams' } })
      s.putLink({ id, kind: 'folder', version: 0, hash: null, metaRev: r.metaRev })
    } catch (e) { if (e instanceof CloudHttpError && e.status === 409) await this.adopt(id, 'folder'); else throw e }
  }
  private async createRemoteDiagram(id: string): Promise<void> {
    const s = this.d.store; const row = s.diagram(id); if (!row) return
    const json = norm(row.json); const h = sha(json)
    try {
      const r = await this.d.api.create({ id, type: 'diagram', name: row.meta.name, folderId: row.meta.folderId, parentId: row.meta.parentId, meta: { kind: row.meta.kind, parentNodeId: row.meta.parentNodeId }, content: JSON.parse(json) })
      s.putLink({ id, kind: 'diagram', version: r.version, hash: h, metaRev: r.metaRev })
    } catch (e) { if (e instanceof CloudHttpError && e.status === 409 && e.code === 'id_taken') await this.adopt(id, 'diagram'); else throw e }
  }
  /** The cloud already has something with this id (this diagram was synced before, or from another computer). Same content: just link. Different: let the person choose. */
  private async adopt(id: string, kind: 'folder' | 'diagram'): Promise<void> {
    const s = this.d.store
    const r = await this.d.api.get(id)
    if (kind === 'folder') { s.putLink({ id, kind, version: 0, hash: null, metaRev: r.metaRev }); return }
    const row = s.diagram(id)!; const remoteJson = JSON.stringify(r.content)
    s.putLink({ id, kind, version: r.version, hash: hashJson(row.json) === hashJson(remoteJson) ? hashJson(remoteJson) : null, metaRev: r.metaRev })
    if (hashJson(row.json) !== hashJson(remoteJson)) this.recordConflict(id, r.version, remoteJson, row.json)
  }

  /** Stops syncing the diagrams (and their zooms). They stay on this computer; in the cloud they are kept, or removed with `deleteRemote`. */
  disable(ids: string[], deleteRemote: boolean): Promise<{ unlinked: number }> {
    return this.run(async () => {
      const s = this.d.store; const all = s.diagrams()
      const set = new Set<string>(); for (const id of ids) for (const d of subtree(id, all)) set.add(d.id)
      let n = 0; const ig = this.ignored()
      for (const id of set) {
        const l = s.link(id); if (!l) continue
        this.clearTimers(id)
        if (deleteRemote) { s.putLink({ id, kind: 'diagram', state: 'deleting' }) } else { s.removeLink(id); ig.add(id) }
        n++
      }
      this.setIgnored(ig)
      if (deleteRemote) for (const id of set) await this.deleteRemote(id)
      this.changed(); return { unlinked: n }
    })
  }
  /** "Sync now": look at the other side right away; once it is reachable everything pending is sent and everything new is taken. */
  syncNow(): Promise<void> {
    this.rt?.poke?.()
    return this.online ? this.run(() => this.afterConnect()) : Promise.resolve()
  }
  /** Resolves once what was scheduled to be sent has gone (or failed): used before a manually opened folder is closed. */
  async settle(maxMs = 30_000): Promise<void> {
    const until = Date.now() + maxMs
    await this.run(async () => {})
    while ((this.timers.size || this.metaTimers.size || this.inflight.size) && Date.now() < until) await sleep(20)
    await this.run(async () => {})
  }
  /** Removes every link (signing in as someone else, or "stop syncing everything"). Local data is untouched. */
  forgetAll(): void { this.d.store.clearLinks(); this.d.store.setState('ignored', null); this.changed() }

  // ================= conflicts =================
  resolve(id: string, keep: 'mine' | 'cloud'): Promise<void> {
    return this.run(async () => {
      const s = this.d.store; const c = s.conflict(id); const l = s.link(id); const row = s.diagram(id)
      if (!c || !l || !row) { s.removeConflict(id); return }
      this.clearTimers(id) // an upload scheduled before the choice would only find nothing to send
      if (keep === 'cloud') {
        s.insertLocalCopy(randomUUID(), row, `${row.meta.name} (my version)`.slice(0, 120)) // your version is never thrown away
        s.applyRemoteDoc(id, c.remoteDoc)
        s.putLink({ id, kind: 'diagram', version: c.remoteVersion, hash: hashJson(c.remoteDoc), state: 'synced', loaded: true, error: null })
        s.removeConflict(id); this.hold.set(id, Date.now() + 1500)
        this.d.ui.mirrored?.({ kind: 'diagram', op: 'save', id })
        this.d.ui.applied(id, true); this.d.ui.listChanged(); this.changed(); return
      }
      if (!this.online) throw new Error('Connect to the cloud to keep your version.')
      for (let i = 0; i < 3; i++) {
        const r = await this.d.api.get(id)
        const json = norm(s.diagram(id)!.json)
        try {
          const done = await this.d.api.put(id, r.version, JSON.parse(json))
          s.putLink({ id, kind: 'diagram', version: done.version, hash: sha(json), state: 'synced', loaded: true, error: null }); s.removeConflict(id); this.say(null); this.changed(); return
        } catch (e) { if (!(e instanceof CloudHttpError && e.status === 409)) throw e }
      }
      throw new Error('The cloud kept changing while saving. Try again.')
    })
  }

  // ================= catching up after a gap =================
  private async flushPending(): Promise<void> {
    const s = this.d.store
    // zooms that appeared under a synced diagram while this computer was offline
    const all = s.diagrams(); const ig = this.ignored()
    const fresh = all.filter((d) => d.parentId && s.link(d.parentId) && !s.link(d.id) && !ig.has(d.id)).map((d) => d.id)
    if (fresh.length) await this.linkDiagrams(fresh).catch((e) => this.say(`A new zoom could not be synced: ${message(e)}`))
    // what the other destination syncs and this one does not yet (it was added later, or could not be reached)
    const theirs = (this.d.peer?.wanted() ?? []).filter((id) => !s.link(id) && !ig.has(id))
    if (theirs.length) await this.linkDiagrams(theirs).catch((e) => this.say(`Syncing failed: ${message(e)}`))
    for (const l of s.links()) {
      if (l.state === 'deleting') await this.deleteRemote(l.id)
      else if (l.metaDirty) await this.pushMeta(l.id)
      else if (l.kind === 'diagram' && l.state !== 'conflict' && this.dirty(l)) this.scheduleUpload(l.id, 0)
    }
  }
}
