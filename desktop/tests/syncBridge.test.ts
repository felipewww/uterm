import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SyncHub } from '../src/main/cloud/bridge'
import { FolderRealtime } from '../src/main/cloud/folderRealtime'
import { FolderRemote, prepareFolder } from '../src/main/cloud/folderRemote'
import { LocalDb, SqliteCloudStore, SqliteDiagramStore } from '../src/main/db/sqliteStore'
import type { SyncTarget } from '../src/shared/cloud'

// Three computers: "mac" reaches only a shared folder, "other" only the cloud, "linux" both, and passes changes along.
// The cloud is stood in for by a second folder: what the bridge does is the same whatever is behind each side.
const BASE = process.env.UTERM_FOLDER_BASE || tmpdir()
const until = async (fn: () => boolean, ms = 8000): Promise<void> => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 15)) } }
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const flow = (n: number) => ({ nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, x: i, y: 0, label: `S${i}` })), edges: [] })

const dirs: string[] = []; const hubs: SyncHub[] = []
afterEach(async () => { for (const h of hubs.splice(0)) h.dispose(); for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true }) })
async function dir(): Promise<string> { const d = await fs.mkdtemp(join(BASE, 'uterm-bridge-')); dirs.push(d); await prepareFolder(d); return d }

function computer(roots: Partial<Record<SyncTarget, string>>, name: string) {
  const db = new LocalDb(':memory:'); const store = new SqliteCloudStore(db); const diagrams = new SqliteDiagramStore(db)
  const set = new Set(Object.keys(roots) as SyncTarget[])
  const dest = (t: SyncTarget) => {
    const deviceId = randomUUID(); const remote = new FolderRemote(roots[t] ?? '/nowhere', () => deviceId)
    return { api: remote, makeRealtime: (h: Parameters<ConstructorParameters<typeof SyncHub>[0]['cloud']['makeRealtime']>[0]) => new FolderRealtime(remote, h, () => deviceId, { checkMs: 25, indexMs: 50 }), account: () => ({ apiUrl: '', user: null, deviceId, deviceName: name, avatar: null, folder: roots.folder ?? null }) }
  }
  const hub = new SyncHub({ store, cloud: dest('cloud'), folder: dest('folder'), configured: (t) => set.has(t), debounceMs: 15, retryMs: 20, ui: { status: () => undefined, applied: () => undefined, listChanged: () => undefined } })
  hubs.push(hub); db.onChange((c) => hub.onLocalChange(c))
  for (const t of set) hub.engines[t].begin()
  const count = (id: string): number => (store.diagram(id) ? (JSON.parse(store.diagram(id)!.json).nodes ?? []).length : -1)
  const online = () => until(() => [...set].every((t) => hub.engines[t].status().conn === 'online'))
  const draw = (title: string, n: number) => { const m = diagrams.create({ name: title, folderId: null }); diagrams.save(m.id, flow(n) as never); return m.id }
  return { db, store, diagrams, hub, set, count, online, draw }
}
async function three() {
  const cloud = await dir(); const share = await dir()
  const mac = computer({ folder: share }, 'mac'); const linux = computer({ cloud, folder: share }, 'linux'); const other = computer({ cloud }, 'other')
  await Promise.all([mac.online(), linux.online(), other.online()])
  return { cloud, share, mac, linux, other }
}

describe('a computer with the cloud and a shared folder', () => {
  it('sends what it syncs to both', async () => {
    const { mac, linux, other } = await three()
    const id = linux.draw('D', 3); await linux.hub.enable([id])
    await until(() => !!mac.store.diagram(id) && !!other.store.diagram(id))
    await until(() => mac.count(id) === 3) // the folder fetches content without being opened
    await other.hub.beforeOpen(id); expect(other.count(id)).toBe(3)
    expect(linux.hub.status().links[id]?.state).toBe('synced')
  })
  it('passes what the folder-only computer makes on to the cloud, and its edits and renames too', async () => {
    const { mac, linux, other } = await three()
    const id = mac.draw('From the Mac', 2); await mac.hub.enable([id])
    await until(() => !!other.store.diagram(id)); await other.hub.activate(id); await until(() => other.count(id) === 2)
    mac.diagrams.save(id, flow(6) as never); await until(() => other.count(id) === 6)
    mac.diagrams.rename(id, 'Renamed'); await until(() => other.store.diagram(id)?.meta.name === 'Renamed')
    expect(linux.count(id)).toBe(6); expect(linux.hub.status().conflicts).toBe(0)
  })
  it('passes what comes from the cloud on to the folder', async () => {
    const { mac, linux, other } = await three()
    const id = other.draw('From the cloud', 4); await other.hub.enable([id])
    await until(() => mac.count(id) === 4)
    expect(linux.count(id)).toBe(4); expect(linux.hub.status().conflicts).toBe(0); expect(mac.hub.status().conflicts).toBe(0)
  })
  it('a folder added later receives what was already synced with the cloud, content included', async () => {
    const cloud = await dir(); const share = await dir()
    const other = computer({ cloud }, 'other'); await other.online()
    const theirs = other.draw('Never opened on linux', 5); await other.hub.enable([theirs])
    const linux = computer({ cloud }, 'linux'); await linux.online()
    const mine = linux.draw('Mine', 2); await linux.hub.enable([mine])
    await until(() => !!linux.store.diagram(theirs)); expect(linux.count(theirs)).toBe(0)
    linux.set.add('folder')
    // a second hub destination needs its own root: the same database, restarted with the folder
    linux.hub.dispose()
    const again = new SyncHub({ store: linux.store, configured: () => true, debounceMs: 15, retryMs: 20, ui: { status: () => undefined, applied: () => undefined, listChanged: () => undefined },
      ...(Object.fromEntries((['cloud', 'folder'] as const).map((t) => { const deviceId = randomUUID(); const remote = new FolderRemote(t === 'cloud' ? cloud : share, () => deviceId); return [t, { api: remote, makeRealtime: (h: never) => new FolderRealtime(remote, h, () => deviceId, { checkMs: 25, indexMs: 50 }), account: () => ({ apiUrl: '', user: null, deviceId, deviceName: 'linux', avatar: null, folder: share }) }] })) as unknown as Pick<ConstructorParameters<typeof SyncHub>[0], 'cloud' | 'folder'>) })
    hubs.push(again); again.engines.folder.begin(); again.engines.cloud.begin()
    const mac = computer({ folder: share }, 'mac'); await mac.online()
    await until(() => mac.count(mine) === 2 && mac.count(theirs) === 5)
    await sleep(200); expect(other.hub.status().conflicts).toBe(0); expect(again.status().conflicts).toBe(0)
    await other.hub.beforeOpen(theirs); expect(other.count(theirs)).toBe(5) // never replaced by the empty placeholder
  })
  it('a removal travels across', async () => {
    const { mac, linux, other } = await three()
    const id = mac.draw('Bye', 1); await mac.hub.enable([id])
    await until(() => !!other.store.diagram(id) && linux.count(id) === 1)
    mac.diagrams.remove(id)
    await until(() => !linux.store.diagram(id) && !other.store.diagram(id))
  })
  it('two different edits on the two sides become a conflict, and nothing is lost', async () => {
    const { mac, linux, other } = await three()
    const id = linux.draw('Both', 1); await linux.hub.enable([id])
    await until(() => mac.count(id) === 1 && !!other.store.diagram(id)); await other.hub.beforeOpen(id)
    linux.hub.engines.cloud.stop('offline'); linux.hub.engines.folder.stop('offline')
    mac.diagrams.save(id, flow(7) as never); other.diagrams.save(id, flow(9) as never); await sleep(300)
    linux.hub.engines.cloud.begin(); linux.hub.engines.folder.begin()
    await until(() => linux.hub.status().conflicts > 0)
    await sleep(300)
    expect(mac.count(id)).toBe(7); expect(other.count(id)).toBe(9); expect([7, 9]).toContain(linux.count(id))
  })
})
