import { fetchAvatar } from './avatar'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { normalizeApiUrl, wsUrlOf, type CloudAccount, type CloudConflict, type CloudDevice, type CloudStatus, type CloudUser, type SyncTarget } from '@shared/cloud'
import type { SqliteCloudStore } from '../db/sqliteStore'
import type { ProjectService } from '../projects/service'
import type { TaskService } from '../tasks/service'
import { SyncHub } from './bridge'
import { CloudNetworkError, HttpCloudApi, type RemoteApi } from './api'
import { FolderRealtime } from './folderRealtime'
import { FolderRemote, prepareFolder } from './folderRemote'
import { browserLogin, cancelLogin } from './login'
import { RealtimeClient } from './realtime'

export interface SecretsLike { get(name: 'cloud:refresh'): string | null; set(name: 'cloud:refresh', v: string): Promise<boolean>; remove(name: 'cloud:refresh'): void; persistent(): boolean }
export interface ServiceDeps {
  store: SqliteCloudStore
  secrets: SecretsLike
  openExternal: (url: string) => Promise<void>
  send: (channel: string, payload?: unknown) => void
  platform: string
  appVersion: string
  /** A default address, from the environment (self-hosting, development); the person can change it. */
  defaultUrl?: string
  devEmail?: string
  fetchFn?: typeof fetch
  projects?: ProjectService | null
  tasks?: TaskService | null
}

/**
 * How this installation syncs: a cloud account (where the API is, who is signed in), a shared folder two computers can both reach, or both,
 * and the engines that run while it does.
 */
export class CloudService {
  readonly api: HttpCloudApi
  readonly sync: SyncHub
  private user: CloudUser | null = null
  private avatar: string | null = null
  private deviceId: string | null = null
  private note: string | null = null
  private folder: FolderRemote | null = null
  /** The folder, looked up on each use: the path can change. */
  private readonly folderApi: RemoteApi = {
    index: async () => this.gate().index(), get: async (id) => this.gate().get(id), create: async (b) => this.gate().create(b),
    put: async (id, v, c) => this.gate().put(id, v, c), patch: async (id, b) => this.gate().patch(id, b), remove: async (id) => this.gate().remove(id)
  }
  private folderLink: FolderRealtime | null = null
  /** how many actions the person asked for are using the folder right now (manual mode) */
  private opened = 0

  constructor(private d: ServiceDeps) {
    this.api = new HttpCloudApi(() => this.apiUrl(), {
      refreshToken: () => d.secrets.get('cloud:refresh'),
      save: async (t) => { await d.secrets.set('cloud:refresh', t) },
      clear: () => d.secrets.remove('cloud:refresh'),
      expired: () => { this.sync.engines.cloud.stop('expired'); this.note = 'Your cloud session ended. Sign in again to keep syncing.'; this.pushStatus() }
    }, d.fetchFn)
    this.adoptFolderOnlyInstall()
    this.sync = new SyncHub({
      store: d.store,
      projects: d.projects,
      tasks: d.tasks,
      configured: (t) => this.configured(t),
      cloud: { api: this.api, account: () => this.account(), makeRealtime: (h) => new RealtimeClient(() => wsUrlOf(this.apiUrl()), () => this.api.token(), h) },
      folder: { api: this.folderApi, account: () => ({ ...this.account(), deviceId: this.folderDevice() }), makeRealtime: (h) => {
        const ms = this.folderEvery() * 1000
        return (this.folderLink = new FolderRealtime(this.dir(), h, () => this.folderDevice(), { manual: ms === 0, checkMs: ms || 3000, indexMs: Math.max(30_000, ms) }))
      } },
      ui: { status: (s) => d.send('sync:status', this.decorate(s)), applied: (id, force) => d.send('sync:applied', { id, force }), listChanged: () => d.send('diagrams:changed') }
    })
    try { this.user = JSON.parse(d.store.getState('user') ?? 'null') as CloudUser | null } catch { this.user = null }
    this.deviceId = d.store.getState('deviceId')
    this.avatar = this.cachedAvatar()
  }
  /** The first folder version kept its links where the cloud's are: move them to the folder's own place. */
  private adoptFolderOnlyInstall(): void {
    const s = this.d.store
    if (s.getState('mode') !== 'folder') return
    const f = s.as('folder')
    for (const l of s.links()) f.putLink(l)
    for (const c of s.conflicts()) f.putConflict(c)
    f.setState('ignored', s.getState('ignored')); s.setState('ignored', null); s.clearLinks()
    s.setState('folderDeviceId', s.getState('deviceId')); s.setState('deviceId', null); s.setState('mode', null)
  }
  private configured(t: SyncTarget): boolean { return t === 'cloud' ? !!this.user : !!this.d.store.getState('folderPath') }
  private folderDevice(): string | null { return this.d.store.getState('folderDeviceId') }
  private dir(): FolderRemote {
    const root = this.d.store.getState('folderPath')
    if (!root) throw new CloudNetworkError('No sync folder is set.')
    return (this.folder ??= new FolderRemote(root, () => this.folderDevice(), () => this.d.store.getState('folderMarker')))
  }

  folderEvery(): number { const v = Number(this.d.store.getState('folderEvery') ?? 0); return Number.isFinite(v) && v >= 0 ? v : 0 }
  /** In manual mode the folder is not touched unless the person asked for something; what waits stays here, as when it is unreachable. */
  private gate(): FolderRemote {
    if (this.folderEvery() === 0 && !this.opened) throw new CloudNetworkError('Waiting for "Sync now".')
    return this.dir()
  }
  /** Runs something the person asked for with the folder open: in manual mode it is opened, looked at, and closed again. */
  async withFolder<T>(fn: () => Promise<T>): Promise<T> {
    if (this.folderEvery() !== 0 || !this.configured('folder')) return fn()
    this.opened++
    try {
      await this.folderLink?.check()
      const out = await fn()
      await this.sync.engines.folder.settle()
      return out
    } finally { if (--this.opened === 0) this.folderLink?.rest() }
  }
  setFolderEvery(seconds: number): CloudAccount {
    this.d.store.setState('folderEvery', String(seconds))
    if (this.configured('folder')) { this.sync.engines.folder.stop(); this.sync.engines.folder.begin() }
    this.pushStatus(); return this.account()
  }

  apiUrl(): string { return this.d.store.getState('apiUrl') ?? this.d.defaultUrl ?? '' }
  account(): CloudAccount { return { apiUrl: this.apiUrl(), user: this.user, deviceId: this.deviceId, deviceName: this.d.store.getState('deviceName') ?? hostname(), avatar: this.avatar, folder: this.d.store.getState('folderPath'), folderEvery: this.folderEvery() } }
  /** The picture kept from an earlier run, if it is still the one the account points to. */
  private cachedAvatar(): string | null {
    try { const c = JSON.parse(this.d.store.getState('avatar') ?? 'null') as { url: string; data: string } | null; return c && this.user && c.url === this.user.avatarUrl ? c.data : null } catch { return null }
  }
  /** Fetches the picture once per address; a failure just leaves the initial letter in its place. */
  private async loadAvatar(): Promise<void> {
    const url = this.user?.avatarUrl
    if (!url || this.avatar) return
    const data = await fetchAvatar(url, this.d.fetchFn)
    if (!data || this.user?.avatarUrl !== url) return
    this.avatar = data; this.d.store.setState('avatar', JSON.stringify({ url, data })); this.pushStatus()
  }
  private decorate(s: CloudStatus): CloudStatus { return { ...s, notice: s.notice ?? this.note } }
  status(): CloudStatus { return this.decorate(this.sync.status()) }
  private pushStatus(): void { this.d.send('sync:status', this.status()) }
  /** Whether a session from an earlier run can be picked up (signed in, with a stored refresh token). */
  resumable(): boolean { return !!this.user && !!this.d.secrets.get('cloud:refresh') && !!this.apiUrl() }

  /** At start-up: if someone was signed in, reconnect. Without an account nothing here touches the network. */
  init(): void {
    void this.loadAvatar()
    if (this.configured('folder')) this.sync.engines.folder.begin()
    if (this.resumable()) this.sync.engines.cloud.begin()
    else if (this.user) { this.note = 'Sign in again to keep syncing.'; this.sync.engines.cloud.stop('expired') }
  }

  setUrl(raw: string): CloudAccount {
    if (this.user) throw new Error('Sign out before changing the cloud address.')
    const u = raw.trim() ? normalizeApiUrl(raw) : ''
    if (u === null) throw new Error('Use an https:// address (http:// is only accepted for this computer).')
    this.d.store.setState('apiUrl', u || null)
    this.pushStatus(); return this.account()
  }

  async login(): Promise<CloudAccount> {
    const apiUrl = this.apiUrl()
    if (!apiUrl) throw new Error('Set the cloud address first.')
    this.note = null
    const r = await browserLogin({ apiUrl, deviceName: this.account().deviceName, platform: this.d.platform, appVersion: this.d.appVersion, open: this.d.openExternal, devEmail: this.d.devEmail })
    const t = await this.api.exchange(r.code, r.verifier)
    // another account than before: what was linked belonged to someone else, so none of it is linked any more (the diagrams stay here, local)
    if (this.user && this.user.id !== t.user.id) { this.sync.engines.cloud.forgetAll(); this.sync.forgetProjects('cloud') }
    const kept = await this.d.secrets.set('cloud:refresh', t.refreshToken)
    this.user = t.user; this.deviceId = t.deviceId; this.avatar = null
    this.d.store.setState('user', JSON.stringify(t.user)); this.d.store.setState('deviceId', t.deviceId)
    if (!kept) this.note = 'This computer has no secure key store, so you will need to sign in again after restarting uTerm.'
    this.sync.engines.cloud.begin(); this.pushStatus(); void this.loadAvatar()
    return this.account()
  }
  cancelLogin(): void { cancelLogin() }

  async logout(): Promise<void> {
    await Promise.race([this.api.logout(), new Promise((r) => setTimeout(r, 3000))])
    this.d.secrets.remove('cloud:refresh'); this.api.forget()
    this.sync.engines.cloud.stop('signed-out')
    this.user = null; this.deviceId = null; this.note = null; this.avatar = null
    this.d.store.setState('user', null); this.d.store.setState('deviceId', null); this.d.store.setState('avatar', null)
    this.pushStatus()
  }
  devices(): Promise<CloudDevice[]> { return this.user ? this.api.devices() : Promise.resolve([]) }
  async removeDevice(id: string): Promise<void> {
    await this.api.removeDevice(id)
    if (id === this.deviceId) { this.d.secrets.remove('cloud:refresh'); this.api.forget(); this.sync.engines.cloud.stop('signed-out'); this.user = null; this.deviceId = null; this.avatar = null; this.d.store.setState('user', null); this.d.store.setState('deviceId', null); this.d.store.setState('avatar', null); this.pushStatus() }
  }
  /**
   * Starts syncing through a folder, with or without a cloud account. An empty folder becomes the sync folder; one that already is one
   * (made on the other computer) is joined. Links to a different folder are dropped first (the diagrams stay here).
   */
  async useFolder(raw: string): Promise<CloudAccount> {
    const { root, id } = await prepareFolder(raw)
    const s = this.d.store; const engine = this.sync.engines.folder
    engine.stop()
    if (s.getState('folderMarker') !== id) { engine.forgetAll(); this.sync.forgetProjects('folder') }
    s.setState('folderPath', root); s.setState('folderMarker', id)
    if (!this.folderDevice()) s.setState('folderDeviceId', randomUUID())
    this.folder = null
    engine.begin(); this.pushStatus()
    if (this.folderEvery() === 0) void this.syncNow().catch(() => undefined) // the first exchange with a folder just chosen
    // the folder can only take what is here: fetch what the cloud has and this computer never opened
    if (this.user) void this.sync.engines.cloud.syncNow().catch(() => undefined)
    return this.account()
  }
  /** Leaves the folder. The diagrams stay on this computer; the copies in the folder stay for the other one. */
  async stopFolder(): Promise<void> {
    const engine = this.sync.engines.folder
    engine.stop('signed-out'); engine.forgetAll(); this.sync.forgetProjects('folder')
    const s = this.d.store
    s.setState('folderPath', null); s.setState('folderMarker', null)
    this.folder = null
    this.pushStatus()
  }
  syncNow(): Promise<void> { return this.withFolder(() => this.sync.syncNow()) }
  conflicts(): CloudConflict[] { return this.sync.conflictList() }
  dispose(): void { this.sync.dispose() }
}
