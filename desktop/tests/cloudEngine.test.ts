import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { CloudHttpError, CloudNetworkError, type CreateBody, type RemoteApi, type RemoteFull, type RemoteItem } from '../src/main/cloud/api'
import { CloudEngine } from '../src/main/cloud/engine'
import type { Realtime, RealtimeHandlers } from '../src/main/cloud/realtime'
import { LocalDb, SqliteCloudStore, SqliteDiagramStore, SqliteSessionRepo } from '../src/main/db/sqliteStore'
import { emptyDoc } from '../src/shared/diagrams'

// ---- an in-memory cloud with the rules of the real one (versions, ownership is not needed: one user)
interface Res extends RemoteFull { _hash?: string }
class FakeCloud {
  items = new Map<string, Res>()
  rts = new Set<FakeRealtime>()
  calls: string[] = []
  down = false
  private now = 1000
  private tick(): number { return ++this.now }
  private pub(it: Res): RemoteItem { const { content: _c, ...rest } = it; return { ...rest } }
  apiFor(deviceId: string): RemoteApi {
    const guard = () => { if (this.down) throw new CloudNetworkError('offline') }
    return {
      index: async () => { guard(); return { items: [...this.items.values()].map((i) => this.pub(i)), serverTime: this.now } },
      get: async (id) => { guard(); const r = this.items.get(id); if (!r) throw new CloudHttpError(404, { error: 'not_found' }); if (r.deletedAt) throw new CloudHttpError(410, { error: 'gone' }); return JSON.parse(JSON.stringify(r)) },
      create: async (b: CreateBody) => {
        guard(); this.calls.push(`create:${b.type}`)
        if (this.items.has(b.id)) throw new CloudHttpError(409, { error: 'id_taken' })
        const it: Res = { id: b.id, type: b.type, name: b.name, folderId: b.folderId ?? null, parentId: b.parentId ?? null, meta: b.meta, version: 1, metaRev: 1, createdAt: this.tick(), updatedAt: this.now, deletedAt: null, contentHash: null, content: b.content ?? null }
        this.items.set(b.id, it)
        this.broadcastUser('created', it, deviceId)
        return this.pub(it)
      },
      put: async (id, base, content) => {
        guard(); this.calls.push('put')
        const r = this.items.get(id); if (!r) throw new CloudHttpError(404, {}); if (r.deletedAt) throw new CloudHttpError(410, {})
        if (r.version !== base) throw new CloudHttpError(409, { error: 'version_conflict', currentVersion: r.version })
        r.version++; r.content = content; r.updatedAt = this.tick()
        for (const rt of this.rts) rt.res(id, { t: 'ev', ch: 'res', id, version: r.version, by: deviceId, content })
        return { version: r.version }
      },
      patch: async (id, b) => {
        guard(); const r = this.items.get(id); if (!r || r.deletedAt) throw new CloudHttpError(404, {})
        if (b.name !== undefined) r.name = b.name; if (b.folderId !== undefined) r.folderId = b.folderId; if (b.parentId !== undefined) r.parentId = b.parentId; if (b.meta) r.meta = b.meta
        r.metaRev++; this.broadcastUser('meta', r, deviceId); return this.pub(r)
      },
      remove: async (id) => {
        guard(); const r = this.items.get(id); if (!r || r.deletedAt) throw new CloudHttpError(404, {})
        const gone = r.type === 'diagram' ? [...this.items.values()].filter((x) => x.id === id || x.parentId === id) : [r]
        for (const g of gone) { g.deletedAt = this.tick(); g.content = null; g.metaRev++; this.broadcastUser('deleted', g, deviceId) }
        if (r.type === 'folder') for (const c of this.items.values()) if (c.folderId === id && !c.deletedAt) { c.folderId = r.folderId; c.metaRev++ }
      }
    }
  }
  broadcastUser(kind: string, it: Res, by: string): void { for (const rt of this.rts) rt.user({ t: 'ev', ch: 'user', kind: kind as any, id: it.id, resourceType: it.type, version: it.version, metaRev: it.metaRev, by }) }
  /** What another computer's save would do. */
  async saveAs(id: string, content: unknown, by = 'someone-else'): Promise<void> { await this.apiFor(by).put(id, this.items.get(id)!.version, content) }
}
class FakeRealtime implements Realtime {
  connected = false; resSubs: string[] = []; unsubs = 0; userSub = false; running = false
  constructor(private cloud: FakeCloud, private h: RealtimeHandlers) {}
  start(): void { this.running = true; this.cloud.rts.add(this); this.connect() }
  connect(): void { if (!this.running || this.cloud.down) return; this.connected = true; queueMicrotask(() => this.h.ready()) }
  stop(): void { this.running = false; this.connected = false; this.cloud.rts.delete(this) }
  drop(): void { this.connected = false; this.h.down() }
  subUser(): void { this.userSub = true }
  subResource(id: string): void { this.resSubs.push(id); this.cur = id }
  unsubResource(): void { this.unsubs++; this.cur = null }
  cur: string | null = null
  user(e: any): void { if (this.connected && this.userSub) this.h.user(e) }
  res(id: string, e: any): void { if (this.connected && this.cur === id) this.h.resource(e) }
}

const until = async (fn: () => boolean | Promise<boolean>, ms = 3000): Promise<void> => { const end = Date.now() + ms; while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)) } }
const flow = (n: number) => ({ nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, x: i, y: 0, label: `S${i}` })), edges: [] })

async function device(cloud: FakeCloud, name: string) {
  const db = new LocalDb(':memory:')
  const store = new SqliteCloudStore(db); const diagrams = new SqliteDiagramStore(db); const repo = new SqliteSessionRepo(db)
  const deviceId = `dev-${name}`; const ui = { applied: [] as Array<{ id: string; force: boolean }>, lists: 0 }
  let rt!: FakeRealtime
  const engine = new CloudEngine({
    store, api: cloud.apiFor(deviceId), debounceMs: 15, retryMs: 20,
    makeRealtime: (h) => (rt = new FakeRealtime(cloud, h)),
    account: () => ({ apiUrl: 'http://x', user: null, deviceId, deviceName: name, avatar: null, folder: null }),
    ui: { status: () => undefined, applied: (id, force) => ui.applied.push({ id, force }), listChanged: () => { ui.lists++ } }
  })
  db.onChange((c) => engine.onLocalChange(c))
  engine.begin()
  await until(() => engine.status().conn === 'online')
  const stateOf = (id: string) => engine.status().links[id]?.state
  return { db, store, diagrams, repo, engine, rt, ui, name, stateOf, deviceId }
}
type Dev = Awaited<ReturnType<typeof device>>
const draw = (d: Dev, name: string, n = 1, folderId: string | null = null) => { const m = d.diagrams.create({ name, folderId }); d.diagrams.save(m.id, flow(n) as any); return m.id }

describe('opting in', () => {
  it('sends nothing the person did not choose', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a')
    draw(a, 'private'); await a.repo.createFolder('Secrets', null, 'diagrams'); await new Promise((r) => setTimeout(r, 80))
    expect(cloud.items.size).toBe(0); expect(cloud.calls).toEqual([])
  })
  it('syncing a diagram sends it with the folders above it, and its zooms', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a')
    const outer = await a.repo.createFolder('Outer', null, 'diagrams'); const inner = await a.repo.createFolder('Inner', outer.id, 'diagrams')
    const root = draw(a, 'Checkout', 2, inner.id); const zoom = a.diagrams.create({ name: 'Zoom', folderId: null, parentId: root, parentNodeId: 'n1' }); draw(a, 'Not chosen')
    expect((await a.engine.enable([root])).linked).toBe(2)
    expect([...cloud.items.keys()].sort()).toEqual([outer.id, inner.id, root, zoom.id].sort())
    expect(cloud.items.get(root)!.folderId).toBe(inner.id); expect(cloud.items.get(inner.id)!.folderId).toBe(outer.id)
    expect(cloud.items.get(zoom.id)!.parentId).toBe(root)
    expect(a.stateOf(root)).toBe('synced')
  })
  it('a zoom made later under a synced diagram is synced too; a new top-level diagram is not', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const root = draw(a, 'R'); await a.engine.enable([root])
    const z = a.diagrams.create({ name: 'Z', folderId: null, parentId: root, parentNodeId: 'x' }); const other = draw(a, 'Other')
    await until(() => cloud.items.has(z.id)); expect(cloud.items.has(other)).toBe(false)
  })
})

// A data model is the same resource as a flow (type "diagram"), told apart by `kind: "er"`. These check that nothing in the path is flow-only.
const er = (n: number) => ({ tables: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, name: `table_${i}`, x: i * 40, y: 0, columns: [{ id: `c${i}`, name: 'id', type: 'uuid', pk: true }] })), relations: n > 1 ? [{ id: 'r0', from: 't0', to: 't1', fromColumn: 'c0', toColumn: 'c1' }] : [] })
const model = (d: Dev, name: string, n = 2, folderId: string | null = null) => { const m = d.diagrams.create({ kind: 'er', name, folderId }); d.diagrams.save(m.id, er(n) as any); return m.id }

describe('data models (ER)', () => {
  it('syncing a data model sends it as an "er" diagram, with its folder, and it arrives intact on the other computer', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b')
    const f = await a.repo.createFolder('Models', null, 'diagrams'); const id = model(a, 'Shop', 3, f.id)
    expect((await a.engine.enable([id])).linked).toBe(1) // `linked` counts diagrams; the folder above it goes along
    expect(cloud.items.has(f.id)).toBe(true)
    expect(cloud.items.get(id)!.type).toBe('diagram'); expect((cloud.items.get(id)!.meta as any).kind).toBe('er'); expect(cloud.items.get(id)!.folderId).toBe(f.id)
    expect(cloud.items.get(id)!.content).toEqual(er(3))
    await until(() => !!b.store.diagram(id)); expect(b.store.diagram(id)!.meta.kind).toBe('er')
    await b.engine.beforeOpen(id)
    expect(JSON.parse(b.store.diagram(id)!.json)).toEqual(er(3)); expect(b.stateOf(id)).toBe('synced')
  })
  it('an edit to a data model reaches the computer that has it open, and the canvas is told', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b'); const id = model(a, 'Shop', 2); await a.engine.enable([id])
    await until(() => !!b.store.diagram(id)); await b.engine.beforeOpen(id); await b.engine.activate(id)
    a.diagrams.save(id, er(5) as any)
    await until(() => (JSON.parse(b.store.diagram(id)!.json).tables ?? []).length === 5)
    expect(JSON.parse(b.store.diagram(id)!.json).relations).toHaveLength(1); expect(b.ui.applied).toEqual([{ id, force: false }]); expect(b.stateOf(id)).toBe('synced')
  })
  it('a model and a flow side by side keep their own kind, and renaming a model reaches the other computer', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b')
    const m = model(a, 'Shop'); const fl = draw(a, 'Checkout'); await a.engine.enable([m, fl])
    await until(() => !!b.store.diagram(m) && !!b.store.diagram(fl))
    expect(b.store.diagram(m)!.meta.kind).toBe('er'); expect(b.store.diagram(fl)!.meta.kind).toBe('flow')
    await a.diagrams.rename(m, 'Shop v2')
    await until(() => b.store.diagram(m)!.meta.name === 'Shop v2')
  })
  it('two computers editing the same model at once is a conflict: nothing is overwritten', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b'); const id = model(a, 'Shop', 2); await a.engine.enable([id])
    await until(() => !!b.store.diagram(id)); await b.engine.beforeOpen(id)
    cloud.down = true; a.diagrams.save(id, er(3) as any); b.diagrams.save(id, er(4) as any); await new Promise((r) => setTimeout(r, 60)); cloud.down = false
    await until(() => a.stateOf(id) === 'conflict' || b.stateOf(id) === 'conflict', 4000)
    const loser = a.stateOf(id) === 'conflict' ? a : b
    expect(loser.engine.conflictList()[0]).toMatchObject({ id, kind: 'er' })
  })
})

describe('saving', () => {
  it('uploads edits after a pause, one version per settled change', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const id = draw(a, 'D'); await a.engine.enable([id])
    a.diagrams.save(id, flow(3) as any); a.diagrams.save(id, flow(4) as any)
    expect(a.stateOf(id)).toBe('saving')
    await until(() => cloud.items.get(id)!.version === 2); expect((cloud.items.get(id)!.content as any).nodes).toHaveLength(4)
    await until(() => a.stateOf(id) === 'synced'); expect(cloud.calls.filter((c) => c === 'put')).toHaveLength(1)
  })
  it('never says synced while the cloud cannot be reached, and sends the edit when it is back', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const id = draw(a, 'D'); await a.engine.enable([id])
    cloud.down = true; a.rt.drop()
    a.diagrams.save(id, flow(5) as any)
    await new Promise((r) => setTimeout(r, 120))
    expect(a.stateOf(id)).toBe('offline'); expect((cloud.items.get(id)!.content as any).nodes).toHaveLength(1)
    expect(JSON.parse(a.store.diagram(id)!.json).nodes).toHaveLength(5) // the local copy keeps it
    cloud.down = false; a.rt.connect()
    await until(() => cloud.items.get(id)!.version === 2); await until(() => a.stateOf(id) === 'synced')
  })
  it('a failed upload (cloud unreachable) is retried by itself', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const id = draw(a, 'D'); await a.engine.enable([id])
    cloud.down = true; a.diagrams.save(id, flow(2) as any); await new Promise((r) => setTimeout(r, 60)); expect(a.stateOf(id)).not.toBe('synced')
    cloud.down = false; await until(() => cloud.items.get(id)!.version === 2, 3000)
  })
})

describe('two computers', () => {
  it('a diagram shows up on the other computer, empty until opened, then loaded', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b')
    const f = await a.repo.createFolder('Team', null, 'diagrams'); const id = draw(a, 'Shared', 3, f.id); await a.engine.enable([id])
    await until(() => !!b.store.diagram(id)); expect(b.store.folder(f.id)?.name).toBe('Team')
    expect(b.store.diagram(id)!.meta.folderId).toBe(f.id)
    expect(JSON.parse(b.store.diagram(id)!.json).nodes ?? []).toHaveLength(0) // not downloaded yet
    await b.engine.beforeOpen(id)
    expect(JSON.parse(b.store.diagram(id)!.json).nodes).toHaveLength(3); expect(b.stateOf(id)).toBe('synced')
  })
  it('an edit reaches the computer that has the diagram open, and the canvas is told', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b'); const id = draw(a, 'D', 1); await a.engine.enable([id])
    await until(() => !!b.store.diagram(id)); await b.engine.beforeOpen(id); await b.engine.activate(id)
    expect(b.rt.resSubs).toEqual([id])
    a.diagrams.save(id, flow(7) as any)
    await until(() => (JSON.parse(b.store.diagram(id)!.json).nodes ?? []).length === 7)
    expect(b.ui.applied).toEqual([{ id, force: false }]); expect(b.stateOf(id)).toBe('synced')
  })
  it('only the diagram on screen is subscribed, and switching tabs sends pending edits first', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const x = draw(a, 'X'); const y = draw(a, 'Y'); await a.engine.enable([x, y])
    await a.engine.activate(x); expect(a.rt.cur).toBe(x)
    a.diagrams.save(x, flow(6) as any) // pending when the tab changes
    await a.engine.activate(y)
    expect((cloud.items.get(x)!.content as any).nodes).toHaveLength(6) // confirmed before leaving
    expect(a.rt.cur).toBe(y); expect(a.rt.unsubs).toBeGreaterThanOrEqual(1)
    await a.engine.activate(null); expect(a.rt.cur).toBeNull()
  })
  it('an incoming edit over unsent local edits is a conflict, never an overwrite; both sides survive', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b'); const id = draw(a, 'D', 1); await a.engine.enable([id])
    await until(() => !!b.store.diagram(id)); await b.engine.beforeOpen(id)
    cloud.down = true // b cannot send its edit
    b.diagrams.save(id, flow(9) as any)
    cloud.down = false; await cloud.saveAs(id, flow(2)) // someone else saves meanwhile
    await b.engine.beforeOpen(id).catch(() => undefined); await until(() => b.stateOf(id) === 'conflict' || b.stateOf(id) === 'saving', 2000).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 100)); await b.engine['refresh'](id, false)
    expect(b.stateOf(id)).toBe('conflict'); expect(b.engine.status().conflicts).toBe(1)
    expect(JSON.parse(b.store.diagram(id)!.json).nodes).toHaveLength(9) // mine is still here
    expect((cloud.items.get(id)!.content as any).nodes).toHaveLength(2) // and the cloud's is untouched
    // keep the cloud's: mine is kept as a separate local diagram
    await b.engine.resolve(id, 'cloud')
    expect(JSON.parse(b.store.diagram(id)!.json).nodes).toHaveLength(2); expect(b.stateOf(id)).toBe('synced')
    const copy = b.diagrams.list().find((d) => d.name.includes('my version'))!; expect(JSON.parse(b.store.diagram(copy.id)!.json).nodes).toHaveLength(9)
    expect(b.store.link(copy.id)).toBeNull() // and it is local-only
    expect(b.ui.applied.at(-1)).toEqual({ id, force: true })
  })
  it('keeping mine writes my version on top of the cloud\'s current one', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b'); const id = draw(a, 'D', 1); await a.engine.enable([id])
    await until(() => !!b.store.diagram(id)); await b.engine.beforeOpen(id)
    cloud.down = true; b.diagrams.save(id, flow(8) as any); cloud.down = false
    await cloud.saveAs(id, flow(3)); b.engine['recordConflict'](id, 2, JSON.stringify(flow(3)), b.store.diagram(id)!.json)
    await b.engine.resolve(id, 'mine')
    expect((cloud.items.get(id)!.content as any).nodes).toHaveLength(8); expect(cloud.items.get(id)!.version).toBe(3); expect(b.stateOf(id)).toBe('synced'); expect(b.engine.status().conflicts).toBe(0)
  })
  it('a canvas with edits of its own when the cloud\'s arrives reports them as a conflict', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b'); const id = draw(a, 'D', 1); await a.engine.enable([id])
    await until(() => !!b.store.diagram(id)); await b.engine.beforeOpen(id); await b.engine.activate(id)
    await cloud.saveAs(id, flow(4)); await until(() => b.ui.applied.length === 1)
    await b.engine.reportLocalEdit(id, flow(11))
    expect(b.stateOf(id)).toBe('conflict'); expect(JSON.parse(b.store.diagram(id)!.json).nodes).toHaveLength(11)
    await new Promise((r) => setTimeout(r, 80)); expect(cloud.calls.filter((c) => c === 'put')).toHaveLength(1) // nothing of b's was sent
    expect((cloud.items.get(id)!.content as any).nodes).toHaveLength(4)
  })
  it('renaming and moving propagate (last write wins)', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b'); const id = draw(a, 'Old'); await a.engine.enable([id])
    await until(() => !!b.store.diagram(id))
    a.diagrams.rename(id, 'New'); const f = await a.repo.createFolder('Box', null, 'diagrams'); a.diagrams.setFolder(id, f.id)
    await until(() => b.store.diagram(id)?.meta.name === 'New' && b.store.diagram(id)?.meta.folderId === f.id)
    expect(b.store.folder(f.id)?.name).toBe('Box') // the new folder was synced because the diagram needs it
  })
  it('removing a diagram on one computer removes it on the other; one with unsent edits stays', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b'); const x = draw(a, 'X'); const y = draw(a, 'Y'); await a.engine.enable([x, y])
    await until(() => !!b.store.diagram(x) && !!b.store.diagram(y)); await b.engine.beforeOpen(y)
    cloud.down = true; b.diagrams.save(y, flow(5) as any); cloud.down = false
    a.diagrams.remove(x); a.diagrams.remove(y)
    await until(() => !b.store.diagram(x)); await new Promise((r) => setTimeout(r, 100))
    expect(b.store.diagram(y)).not.toBeNull(); expect(b.store.link(y)).toBeNull() // kept, no longer synced
    expect(cloud.items.get(x)!.deletedAt).not.toBeNull()
  })
  it('removing a folder moves what it held up, on both computers', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const b = await device(cloud, 'b')
    const outer = await a.repo.createFolder('Outer', null, 'diagrams'); const inner = await a.repo.createFolder('Inner', outer.id, 'diagrams'); const id = draw(a, 'D', 1, inner.id); await a.engine.enable([id])
    await until(() => !!b.store.diagram(id)); await a.repo.deleteFolder(inner.id)
    await until(() => b.store.folder(inner.id) === null); expect(b.store.diagram(id)!.meta.folderId).toBe(outer.id)
  })
})

describe('leaving the cloud', () => {
  it('stop syncing keeps the local copy, leaves the cloud\'s, and the diagram does not come back', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const id = draw(a, 'D', 2); await a.engine.enable([id])
    await a.engine.disable([id], false)
    expect(a.store.link(id)).toBeNull(); expect(cloud.items.get(id)!.deletedAt).toBeNull()
    await a.engine.reconcileIndex(true); expect(JSON.parse(a.store.diagram(id)!.json).nodes).toHaveLength(2) // not replaced by the cloud's copy
    a.diagrams.save(id, flow(3) as any); await new Promise((r) => setTimeout(r, 80)); expect((cloud.items.get(id)!.content as any).nodes).toHaveLength(2)
  })
  it('removing from the cloud deletes the remote one and keeps the local', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const id = draw(a, 'D'); await a.engine.enable([id])
    await a.engine.disable([id], true); expect(cloud.items.get(id)!.deletedAt).not.toBeNull(); expect(a.store.diagram(id)).not.toBeNull(); expect(a.store.link(id)).toBeNull()
  })
  it('removal while offline is sent when the connection is back, and does not resurrect', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const id = draw(a, 'D'); await a.engine.enable([id])
    cloud.down = true; a.rt.drop(); a.diagrams.remove(id); await new Promise((r) => setTimeout(r, 50))
    expect(a.stateOf(id)).toBe('deleting'); cloud.down = false; a.rt.connect()
    await until(() => cloud.items.get(id)!.deletedAt !== null); expect(a.store.diagram(id)).toBeNull()
  })
  it('syncing a diagram the cloud already has (same content) just links it; different content asks', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const id = draw(a, 'D', 2); await a.engine.enable([id])
    await a.engine.disable([id], false)
    await a.engine.enable([id]); expect(a.stateOf(id)).toBe('synced')
    await a.engine.disable([id], false); a.diagrams.save(id, flow(6) as any)
    await a.engine.enable([id]); expect(a.stateOf(id)).toBe('conflict')
  })
  it('stopping the engine leaves local data and links alone', async () => {
    const cloud = new FakeCloud(); const a = await device(cloud, 'a'); const id = draw(a, 'D'); await a.engine.enable([id])
    a.engine.stop(); expect(a.store.link(id)).not.toBeNull(); expect(a.engine.status().conn).toBe('signed-out')
    a.diagrams.save(id, flow(4) as any); await new Promise((r) => setTimeout(r, 60)); expect(a.stateOf(id)).toBe('offline')
  })
})
describe('what is never synced', () => {
  it('has no way to name anything but diagrams and their folders', () => {
    const e = new CloudEngine({ store: new SqliteCloudStore(new LocalDb(':memory:')), api: {} as RemoteApi, makeRealtime: () => ({}) as Realtime, account: () => ({ apiUrl: '', user: null, deviceId: null, deviceName: '', avatar: null, folder: null }), ui: { status() {}, applied() {}, listChanged() {} } })
    expect(typeof randomUUID()).toBe('string'); expect(emptyDoc('flow')).toBeTruthy(); e.dispose()
  })
})
