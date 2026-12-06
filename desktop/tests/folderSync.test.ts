import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CloudEngine } from '../src/main/cloud/engine'
import { FolderRealtime } from '../src/main/cloud/folderRealtime'
import { FolderRemote, prepareFolder } from '../src/main/cloud/folderRemote'
import { LocalDb, SqliteCloudStore, SqliteDiagramStore, SqliteSessionRepo } from '../src/main/db/sqliteStore'
import { emptyDoc } from '../src/shared/diagrams'

// Two computers (two databases, two engines) that share nothing but a folder, as a Mac and a Linux machine do through sshfs.
// UTERM_FOLDER_BASE=/path/on/a/network/mount runs the same checks on that mount (default: the system temp folder)
const BASE = process.env.UTERM_FOLDER_BASE || tmpdir()
const until = async (fn: () => boolean | Promise<boolean>, ms = 5000): Promise<void> => { const end = Date.now() + ms; while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)) } }
const flow = (n: number) => ({ nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, x: i, y: 0, label: `S${i}` })), edges: [] })
const nodes = (json: string): number => (JSON.parse(json).nodes ?? []).length

const toClean: string[] = []; const engines: CloudEngine[] = []
afterEach(async () => { for (const e of engines.splice(0)) e.dispose(); for (const d of toClean.splice(0)) await fs.rm(d, { recursive: true, force: true }) })

async function computer(root: string, name: string, seed?: (d: { db: LocalDb; store: SqliteCloudStore; diagrams: SqliteDiagramStore }) => void) {
  const db = new LocalDb(':memory:'); const store = new SqliteCloudStore(db); const diagrams = new SqliteDiagramStore(db); const repo = new SqliteSessionRepo(db)
  seed?.({ db, store, diagrams })
  const deviceId = randomUUID(); const ui = { applied: [] as Array<{ id: string; force: boolean }> }
  const remote = new FolderRemote(root, () => deviceId)
  const engine = new CloudEngine({
    store, api: remote, debounceMs: 15, retryMs: 20,
    makeRealtime: (h) => new FolderRealtime(remote, h, () => deviceId, { checkMs: 25, indexMs: 50 }),
    account: () => ({ apiUrl: '', user: null, deviceId, deviceName: name, avatar: null, folder: root }),
    ui: { status: () => undefined, applied: (id, force) => ui.applied.push({ id, force }), listChanged: () => undefined }
  })
  engines.push(engine)
  db.onChange((c) => engine.onLocalChange(c))
  engine.begin()
  const stateOf = (id: string) => engine.status().links[id]?.state
  return { db, store, diagrams, repo, engine, ui, stateOf, deviceId, name }
}
type Computer = Awaited<ReturnType<typeof computer>>
async function folder(): Promise<string> { const d = await fs.mkdtemp(join(BASE, 'uterm-sync-')); toClean.push(d, `${d}-away`); await prepareFolder(d); return d }
const online = (c: Computer) => until(() => c.engine.status().conn === 'online')
const draw = (c: Computer, name: string, n = 1) => { const m = c.diagrams.create({ name, folderId: null }); c.diagrams.save(m.id, flow(n) as never); return m.id }

describe('two computers through a shared folder', () => {
  it('a diagram synced on one shows up on the other, empty until opened, then loaded', async () => {
    const root = await folder(); const mac = await computer(root, 'mac'); const linux = await computer(root, 'linux'); await online(mac); await online(linux)
    const f = await mac.repo.createFolder('Team', null, 'diagrams'); const id = draw(mac, 'Shared', 3); mac.diagrams.setFolder(id, f.id)
    expect((await mac.engine.enable([id])).linked).toBe(1)
    await until(() => !!linux.store.diagram(id)); expect(linux.store.folder(f.id)?.name).toBe('Team')
    expect(nodes(linux.store.diagram(id)!.json)).toBe(0)
    await linux.engine.beforeOpen(id); expect(nodes(linux.store.diagram(id)!.json)).toBe(3); expect(linux.stateOf(id)).toBe('synced')
  })
  it('an edit reaches the computer that has the diagram open, and its canvas is told', async () => {
    const root = await folder(); const mac = await computer(root, 'mac'); const linux = await computer(root, 'linux'); await online(mac); await online(linux)
    const id = draw(mac, 'D', 1); await mac.engine.enable([id])
    await until(() => !!linux.store.diagram(id)); await linux.engine.beforeOpen(id); await linux.engine.activate(id)
    mac.diagrams.save(id, flow(7) as never)
    await until(() => nodes(linux.store.diagram(id)!.json) === 7)
    expect(linux.ui.applied).toEqual([{ id, force: false }]); expect(linux.stateOf(id)).toBe('synced')
    linux.diagrams.save(id, flow(9) as never) // and back the other way; the mac has it closed, so it only takes it when it opens it
    await until(async () => nodes(JSON.stringify((await new FolderRemote(root, () => 'x').get(id)).content)) === 9)
    await mac.engine.beforeOpen(id); expect(nodes(mac.store.diagram(id)!.json)).toBe(9)
  })
  it('editing the same diagram on both before they meet is a conflict: nothing is overwritten', async () => {
    const root = await folder(); const mac = await computer(root, 'mac'); const linux = await computer(root, 'linux'); await online(mac); await online(linux)
    const id = draw(mac, 'D', 1); await mac.engine.enable([id]); await until(() => !!linux.store.diagram(id)); await linux.engine.beforeOpen(id)
    mac.diagrams.save(id, flow(4) as never)
    await until(async () => nodes(JSON.stringify((await new FolderRemote(root, () => 'x').get(id)).content)) === 4) // the folder holds the mac's version
    linux.diagrams.save(id, flow(6) as never) // based on the version before the mac's save
    await until(() => linux.stateOf(id) === 'conflict')
    expect(nodes(linux.store.diagram(id)!.json)).toBe(6) // what was typed here is still here
    expect(linux.engine.conflictList()[0]).toMatchObject({ id, kind: 'flow' })
    await linux.engine.resolve(id, 'cloud'); expect(nodes(linux.store.diagram(id)!.json)).toBe(4)
  })
  it('with the folder out of reach it says offline and keeps the edit; when it is back, the edit goes through', async () => {
    const root = await folder(); const mac = await computer(root, 'mac'); await online(mac)
    const id = draw(mac, 'D', 1); await mac.engine.enable([id]); await until(() => mac.stateOf(id) === 'synced')
    await fs.rename(root, `${root}-away`) // the share is gone
    await until(() => mac.engine.status().conn === 'offline')
    mac.diagrams.save(id, flow(5) as never)
    await new Promise((r) => setTimeout(r, 150))
    expect(mac.stateOf(id)).toBe('offline') // never "synced" while it cannot be saved
    expect(nodes(mac.store.diagram(id)!.json)).toBe(5)
    await fs.rename(`${root}-away`, root) // it is back
    await until(() => mac.engine.status().conn === 'online'); await until(() => mac.stateOf(id) === 'synced')
    expect(nodes(JSON.stringify((await new FolderRemote(root, () => 'x').get(id)).content)) ).toBe(5)
  })
  it('a diagram that is already here but not linked is never replaced by the folder\'s copy', async () => {
    const root = await folder(); const mac = await computer(root, 'mac'); await online(mac)
    const id = draw(mac, 'Same id', 2); await mac.engine.enable([id]); await until(() => mac.stateOf(id) === 'synced')
    // the other computer once had this diagram, and has edits of its own that the folder never saw
    const linux = await computer(root, 'linux', ({ store }) => store.applyRemoteDiagram(id, { meta: { name: 'Same id', kind: 'flow', folderId: null, parentId: null, parentNodeId: null }, json: JSON.stringify(flow(8)), createdAt: 1 }))
    await online(linux); await until(() => linux.engine.conflictList().length === 1)
    expect(nodes(linux.store.diagram(id)!.json)).toBe(8)
    expect(linux.engine.conflictList()[0]).toMatchObject({ id })
  })
  it('the same diagram on both with the same content is simply linked, no conflict', async () => {
    const root = await folder(); const mac = await computer(root, 'mac'); await online(mac)
    const id = draw(mac, 'Same', 3); await mac.engine.enable([id]); await until(() => mac.stateOf(id) === 'synced')
    const linux = await computer(root, 'linux', ({ store }) => store.applyRemoteDiagram(id, { meta: { name: 'Same', kind: 'flow', folderId: null, parentId: null, parentNodeId: null }, json: JSON.stringify(flow(3)), createdAt: 1 }))
    await online(linux); await until(() => linux.stateOf(id) === 'synced')
    expect(linux.engine.conflictList()).toHaveLength(0); expect(nodes(linux.store.diagram(id)!.json)).toBe(3)
  })
  it('"sync now" picks up what changed in the folder without waiting', async () => {
    const root = await folder(); const mac = await computer(root, 'mac'); await online(mac)
    const id = draw(mac, 'D', 1); await mac.engine.enable([id]); await until(() => mac.stateOf(id) === 'synced')
    const other = new FolderRemote(root, () => 'someone')
    const made = randomUUID(); await other.create({ id: made, type: 'diagram', name: 'From the other side', meta: { kind: 'flow' }, content: emptyDoc('flow') })
    await mac.engine.syncNow(); await until(() => !!mac.store.diagram(made), 1500)
  })
})
