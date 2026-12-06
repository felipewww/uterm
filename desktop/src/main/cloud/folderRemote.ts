import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { CloudHttpError, CloudNetworkError, type CreateBody, type RemoteApi, type RemoteFull, type RemoteItem } from './api'

/**
 * A folder two computers can both reach (for example one on a Mac, mounted on a Linux machine with sshfs) as the place synced diagrams live,
 * speaking the same calls as the cloud API, so the sync engine, the conflict rules and the interface are the same ones. No server, no account,
 * nothing on the internet.
 *
 *   <root>/.uterm-sync.json          marks the folder as a uTerm sync folder (and says which one it is)
 *   <root>/items/<id>.json           what the cloud would answer for the resource, without its content (version, metaRev, name, ...)
 *   <root>/content/<id>.<v>.json     the content of version <v>; a version is written once and never changed
 *   <root>/.locks/<id>/              held (by mkdir, which is atomic) while one computer changes that resource
 *
 * Every file is written to a temporary name and renamed into place, so another computer never reads half a file. A save is checked
 * against the version it was based on while the resource is locked, exactly like the server does, and is refused with the same 409.
 */
export const MARKER = '.uterm-sync.json'
const DIRS = ['items', 'content', '.locks'] as const
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A removed resource is remembered for this long, so a computer that was away still learns about the removal (same as the cloud). */
const TOMBSTONE_MS = 30 * 24 * 3600 * 1000
/** A file call that does not answer in this time is given up (a network mount can hang for minutes). */
const OP_TIMEOUT_MS = 15_000
const LOCK_WAIT_MS = 8_000
/** A lock older than this was left by a computer that stopped halfway; it is taken over. */
const LOCK_STALE_MS = 60_000
/** The marker was read this recently: not read again for each call. */
const MARKER_TTL_MS = 2_000
const IGNORED_ENTRIES = new Set(['.DS_Store', '.localized', 'Thumbs.db', 'desktop.ini'])

const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const codeOf = (e: unknown): string => String((e as { code?: unknown })?.code ?? '')

interface Stored extends RemoteItem { by: string | null }
const publicItem = (i: Stored): RemoteItem => ({ id: i.id, type: i.type, name: i.name, folderId: i.folderId, parentId: i.parentId, meta: i.meta, version: i.version, metaRev: i.metaRev, createdAt: i.createdAt, updatedAt: i.updatedAt, deletedAt: i.deletedAt, contentHash: i.contentHash })

export interface FolderMarker { format: 1; id: string; createdAt: number }

/**
 * Makes a folder a sync folder, or recognises one that already is. An empty folder becomes one; a folder that holds anything else is refused,
 * so a wrong click (or an unmounted share that left an empty local directory behind) never fills an unrelated place with sync files.
 */
export async function prepareFolder(raw: string): Promise<{ root: string; id: string; created: boolean }> {
  if (!isAbsolute(raw)) throw new Error('Pick a folder (an absolute path).')
  const root = resolve(raw)
  let st
  try { st = await fs.stat(root) } catch { throw new Error('That folder does not exist or cannot be reached.') }
  if (!st.isDirectory()) throw new Error('That is not a folder.')
  try {
    const m = JSON.parse(await fs.readFile(join(root, MARKER), 'utf8')) as FolderMarker
    if (m?.format === 1 && typeof m.id === 'string' && m.id) { for (const d of DIRS) await fs.mkdir(join(root, d)).catch((e) => { if (codeOf(e) !== 'EEXIST') throw e }); return { root, id: m.id, created: false } }
    throw new Error('That folder has a sync marker from a newer or unknown version of uTerm.')
  } catch (e) {
    if (codeOf(e) !== 'ENOENT') { if (e instanceof SyntaxError) throw new Error('The sync marker in that folder is damaged.'); throw e }
  }
  const entries = (await fs.readdir(root)).filter((n) => !IGNORED_ENTRIES.has(n))
  if (entries.length) throw new Error('That folder is not empty and is not a uTerm sync folder yet. Pick an empty folder, or the sync folder you already made.')
  const id = randomUUID()
  for (const d of DIRS) await fs.mkdir(join(root, d))
  await fs.writeFile(join(root, MARKER), JSON.stringify({ format: 1, id, createdAt: Date.now() } satisfies FolderMarker))
  return { root, id, created: true }
}

export class FolderRemote implements RemoteApi {
  private markerOk = 0
  /**
   * @param root the folder, as this computer sees it
   * @param deviceId who is writing (recorded with each change)
   * @param expectedMarker the folder this computer last used, if any: a different one is refused rather than mixed in
   */
  constructor(readonly root: string, private deviceId: () => string | null, private expectedMarker: () => string | null = () => null) {}

  private p(...parts: string[]): string { return join(this.root, ...parts) }
  private itemPath(id: string): string { return this.p('items', `${safe(id)}.json`) }
  private contentPath(id: string, v: number): string { return this.p('content', `${safe(id)}.${v}.json`) }

  /** The folder is there, is a sync folder and is the expected one. `force` skips the short memory of the last answer. */
  async probe(force = true): Promise<string> {
    if (!force && Date.now() - this.markerOk < MARKER_TTL_MS) return this.expectedMarker() ?? ''
    let m: FolderMarker
    try { m = JSON.parse(await this.withTimeout(fs.readFile(this.p(MARKER), 'utf8'))) as FolderMarker } catch (e) {
      if (e instanceof CloudNetworkError) throw e
      throw new CloudNetworkError(codeOf(e) === 'ENOENT' ? 'The sync folder is not reachable (is the drive or share connected?).' : `The sync folder cannot be read (${codeOf(e) || (e as Error).message}).`)
    }
    if (m?.format !== 1 || !m.id) throw new CloudNetworkError('That is not a uTerm sync folder.')
    const want = this.expectedMarker()
    if (want && want !== m.id) throw new CloudNetworkError('This is a different sync folder from the one this computer was using.')
    this.markerOk = Date.now()
    return m.id
  }

  private async withTimeout<T>(p: Promise<T>): Promise<T> {
    let t: NodeJS.Timeout | undefined
    try { return await Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new CloudNetworkError('The sync folder did not answer in time.')), OP_TIMEOUT_MS) })]) } finally { clearTimeout(t) }
  }
  /** One call into the folder: checked to be reachable first, bounded in time, and every file-system failure told as "cannot be reached". */
  private async io<T>(fn: () => Promise<T>): Promise<T> {
    await this.probe(false)
    try { return await this.withTimeout(fn()) } catch (e) {
      if (e instanceof CloudHttpError || e instanceof CloudNetworkError) throw e
      this.markerOk = 0
      throw new CloudNetworkError(`The sync folder cannot be used (${codeOf(e) || (e as Error).message}).`)
    }
  }

  private async readText(path: string): Promise<string | null> {
    try { return await fs.readFile(path, 'utf8') } catch (e) { if (codeOf(e) === 'ENOENT') return null; throw e }
  }
  private async readItem(id: string): Promise<Stored | null> {
    const text = await this.readText(this.itemPath(id))
    if (text === null) return null
    try { return JSON.parse(text) as Stored } catch { throw new CloudNetworkError('A file in the sync folder could not be read. Try again in a moment.') }
  }
  private async writeAtomic(path: string, text: string): Promise<void> {
    const tmp = `${path}.${randomUUID().slice(0, 8)}.tmp`
    try { await fs.writeFile(tmp, text); await fs.rename(tmp, path) } catch (e) { await fs.unlink(tmp).catch(() => undefined); throw e }
  }

  /** Runs `fn` while this computer is the only one changing the resource. */
  private async locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const dir = this.p('.locks', safe(id)); const until = Date.now() + LOCK_WAIT_MS
    for (;;) {
      try { await fs.mkdir(dir); break } catch (e) {
        if (codeOf(e) !== 'EEXIST') throw e
        try { const st = await fs.stat(dir); if (Date.now() - st.mtimeMs > LOCK_STALE_MS) await fs.rmdir(dir).catch(() => undefined) } catch { /* released meanwhile */ }
        if (Date.now() > until) throw new CloudNetworkError('The sync folder is busy: another computer is changing the same diagram. Try again in a moment.')
        await sleep(30 + Math.random() * 60)
      }
    }
    try { return await fn() } finally { await fs.rmdir(dir).catch(() => undefined) }
  }

  // ---- RemoteApi
  async index(): Promise<{ items: RemoteItem[]; serverTime: number }> {
    return this.io(async () => ({ items: (await this.all()).map(publicItem), serverTime: Date.now() }))
  }
  /** Every item (not the content). Tombstones past their keeping time are dropped here, since nothing else visits them. */
  private async all(): Promise<Stored[]> {
    const names = (await fs.readdir(this.p('items'))).filter((n) => n.endsWith('.json') && ID.test(n.slice(0, -5)))
    const out: Stored[] = []; const now = Date.now()
    for (let i = 0; i < names.length; i += 8) {
      const got = await Promise.all(names.slice(i, i + 8).map((n) => this.readItem(n.slice(0, -5)).catch(() => null)))
      for (const it of got) {
        if (!it) continue
        if (it.deletedAt && now - it.deletedAt > TOMBSTONE_MS) { await fs.unlink(this.itemPath(it.id)).catch(() => undefined); continue }
        out.push(it)
      }
    }
    return out
  }
  /** What the live check needs: the stored item, nothing else. */
  async peek(id: string): Promise<{ version: number; metaRev: number; deletedAt: number | null; by: string | null } | null> {
    return this.io(async () => { const it = await this.readItem(id); return it ? { version: it.version, metaRev: it.metaRev, deletedAt: it.deletedAt, by: it.by } : null })
  }
  /** A cheap picture of the whole list, to notice that something changed. */
  async snapshot(): Promise<Map<string, { sig: string; type: 'folder' | 'diagram'; version: number; metaRev: number; deleted: boolean }>> {
    return this.io(async () => new Map((await this.all()).map((i) => [i.id, { sig: `${i.version}:${i.metaRev}:${i.deletedAt ? 1 : 0}`, type: i.type, version: i.version, metaRev: i.metaRev, deleted: !!i.deletedAt }])))
  }

  async get(id: string): Promise<RemoteFull> {
    return this.io(async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const it = await this.readItem(id)
        if (!it) throw new CloudHttpError(404, { error: 'not_found' })
        if (it.deletedAt) throw new CloudHttpError(410, { error: 'gone' })
        let content: unknown = null
        if (it.contentHash) {
          const text = await this.readText(this.contentPath(id, it.version))
          if (text === null) { await sleep(60); continue } // a newer version replaced it between the two reads: read the item again
          content = JSON.parse(text)
        }
        return { ...publicItem(it), content }
      }
      throw new CloudNetworkError('The sync folder changed while it was being read. Try again in a moment.')
    })
  }

  async create(b: CreateBody): Promise<RemoteItem> {
    return this.io(() => this.locked(b.id, async () => {
      if (await this.readItem(b.id)) throw new CloudHttpError(409, { error: 'id_taken' })
      const now = Date.now()
      const item: Stored = { id: b.id, type: b.type, name: b.name, folderId: b.folderId ?? null, parentId: b.parentId ?? null, meta: b.meta ?? {}, version: 1, metaRev: 1, createdAt: now, updatedAt: now, deletedAt: null, contentHash: null, by: this.deviceId() }
      if (b.content !== undefined && b.content !== null) { const text = JSON.stringify(b.content); await this.writeAtomic(this.contentPath(b.id, 1), text); item.contentHash = sha(text) }
      await this.writeAtomic(this.itemPath(b.id), JSON.stringify(item))
      return publicItem(item)
    }))
  }

  async put(id: string, baseVersion: number, content: unknown): Promise<{ version: number }> {
    return this.io(() => this.locked(id, async () => {
      const it = await this.readItem(id)
      if (!it) throw new CloudHttpError(404, { error: 'not_found' })
      if (it.deletedAt) throw new CloudHttpError(410, { error: 'gone' })
      if (it.version !== baseVersion) throw new CloudHttpError(409, { error: 'version_conflict', currentVersion: it.version })
      const v = it.version + 1; const text = JSON.stringify(content)
      await this.writeAtomic(this.contentPath(id, v), text) // the new version first, then the item that points to it
      await this.writeAtomic(this.itemPath(id), JSON.stringify({ ...it, version: v, updatedAt: Date.now(), contentHash: sha(text), by: this.deviceId() } satisfies Stored))
      if (it.contentHash) await fs.unlink(this.contentPath(id, it.version)).catch(() => undefined)
      return { version: v }
    }))
  }

  async patch(id: string, b: { name?: string; folderId?: string | null; parentId?: string | null; meta?: Record<string, unknown> }): Promise<RemoteItem> {
    return this.io(() => this.locked(id, async () => {
      const it = await this.readItem(id)
      if (!it || it.deletedAt) throw new CloudHttpError(404, { error: 'not_found' })
      const next: Stored = { ...it, name: b.name ?? it.name, folderId: b.folderId !== undefined ? b.folderId : it.folderId, parentId: b.parentId !== undefined ? b.parentId : it.parentId, meta: b.meta ?? it.meta, metaRev: it.metaRev + 1, updatedAt: Date.now(), by: this.deviceId() }
      await this.writeAtomic(this.itemPath(id), JSON.stringify(next))
      return publicItem(next)
    }))
  }

  /** A diagram goes with its zooms; a folder goes alone and what was inside moves up one level (the same as the cloud). */
  async remove(id: string): Promise<void> {
    return this.io(async () => {
      const target = await this.readItem(id)
      if (!target || target.deletedAt) throw new CloudHttpError(404, { error: 'not_found' })
      const all = await this.all()
      const gone: string[] = [id]; const moved: string[] = []
      if (target.type === 'folder') for (const i of all) { if (!i.deletedAt && i.folderId === id) moved.push(i.id) }
      else for (let k = 0; k < gone.length; k++) for (const i of all) if (!i.deletedAt && i.parentId === gone[k] && !gone.includes(i.id)) gone.push(i.id)
      const now = Date.now()
      for (const g of gone) await this.locked(g, async () => {
        const it = await this.readItem(g); if (!it || it.deletedAt) return
        await this.writeAtomic(this.itemPath(g), JSON.stringify({ ...it, deletedAt: now, contentHash: null, metaRev: it.metaRev + 1, updatedAt: now, by: this.deviceId() } satisfies Stored))
        if (it.contentHash) await fs.unlink(this.contentPath(g, it.version)).catch(() => undefined)
      })
      for (const m of moved) await this.locked(m, async () => {
        const it = await this.readItem(m); if (!it || it.deletedAt || it.folderId !== id) return
        await this.writeAtomic(this.itemPath(m), JSON.stringify({ ...it, folderId: target.folderId, metaRev: it.metaRev + 1, updatedAt: now, by: this.deviceId() } satisfies Stored))
      })
    })
  }
}

/** Ids come from files other computers wrote: anything that is not a UUID never becomes part of a path. */
function safe(id: string): string {
  if (!ID.test(id)) throw new CloudHttpError(400, { error: 'bad_id', message: 'That is not a valid id.' })
  return id
}
