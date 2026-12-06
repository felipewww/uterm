import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CloudHttpError, CloudNetworkError } from '../src/main/cloud/api'
import { FolderRemote, MARKER, prepareFolder } from '../src/main/cloud/folderRemote'

// UTERM_FOLDER_BASE=/path/on/a/network/mount runs the same checks on that mount (default: the system temp folder)
const BASE = process.env.UTERM_FOLDER_BASE || tmpdir()
const dirs: string[] = []
afterEach(async () => { for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true }) })
const tmp = async (): Promise<string> => { const d = await fs.mkdtemp(join(BASE, 'uterm-folder-')); dirs.push(d); return d }
/** A folder made ready, and two "computers" writing to it. */
async function shared() {
  const root = await tmp(); await prepareFolder(root)
  return { root, a: new FolderRemote(root, () => 'dev-a'), b: new FolderRemote(root, () => 'dev-b') }
}
const diagram = (id = randomUUID(), extra: object = {}) => ({ id, type: 'diagram' as const, name: 'Checkout', folderId: null, parentId: null, meta: { kind: 'flow' }, ...extra })
const status = async (p: Promise<unknown>): Promise<number | string> => { try { await p; return 'ok' } catch (e) { return e instanceof CloudHttpError ? e.status : e instanceof CloudNetworkError ? 'network' : String(e) } }

describe('choosing a folder', () => {
  it('an empty folder becomes a sync folder, and choosing it again recognises it', async () => {
    const root = await tmp()
    const first = await prepareFolder(root); expect(first.created).toBe(true)
    expect((await fs.readdir(root)).sort()).toEqual(['.locks', '.uterm-sync.json', 'content', 'items'].sort())
    const again = await prepareFolder(root); expect(again).toMatchObject({ created: false, id: first.id })
  })
  it('a folder that holds anything else is refused, system litter aside', async () => {
    const root = await tmp(); await fs.writeFile(join(root, '.DS_Store'), 'x'); expect((await prepareFolder(root)).created).toBe(true)
    const busy = await tmp(); await fs.writeFile(join(busy, 'notes.txt'), 'mine')
    await expect(prepareFolder(busy)).rejects.toThrow(/not empty/)
    expect(await fs.readdir(busy)).toEqual(['notes.txt']) // nothing was written there
  })
  it('refuses what is not an absolute path to a folder', async () => {
    await expect(prepareFolder('relative/dir')).rejects.toThrow(/absolute/)
    await expect(prepareFolder(join(tmpdir(), `nope-${randomUUID()}`))).rejects.toThrow(/does not exist/)
    const file = join(await tmp(), 'f'); await fs.writeFile(file, 'x'); await expect(prepareFolder(file)).rejects.toThrow(/not a folder/)
  })
})

describe('the folder as the place diagrams live', () => {
  it('creates, reads, saves, renames and lists like the cloud does, one version per save', async () => {
    const { a, b } = await shared(); const d = diagram()
    const made = await a.create({ ...d, content: { nodes: [1] } }); expect(made).toMatchObject({ version: 1, metaRev: 1, name: 'Checkout' })
    expect((await b.get(d.id)).content).toEqual({ nodes: [1] })
    expect(await b.put(d.id, 1, { nodes: [1, 2] })).toEqual({ version: 2 })
    expect(await a.get(d.id)).toMatchObject({ version: 2, content: { nodes: [1, 2] } })
    expect(await a.patch(d.id, { name: 'Pay' })).toMatchObject({ name: 'Pay', metaRev: 2, version: 2 })
    const { items } = await b.index(); expect(items).toHaveLength(1); expect(items[0]).toMatchObject({ id: d.id, name: 'Pay', version: 2 })
    expect((await fs.readdir(join(a.root, 'content'))).length).toBe(1) // older versions are not kept
  })
  it('a save based on an old version is refused with the cloud\'s own 409, and nothing is overwritten', async () => {
    const { a, b } = await shared(); const d = diagram(); await a.create({ ...d, content: { v: 1 } }); await a.put(d.id, 1, { v: 2 })
    const err = await b.put(d.id, 1, { v: 'mine' }).catch((e) => e as CloudHttpError)
    expect(err).toBeInstanceOf(CloudHttpError); expect(err).toMatchObject({ status: 409, code: 'version_conflict', body: { currentVersion: 2 } })
    expect((await a.get(d.id)).content).toEqual({ v: 2 })
  })
  it('two computers saving at the same moment: exactly one wins, the other gets the conflict', async () => {
    const { a, b } = await shared(); const d = diagram(); await a.create({ ...d, content: { v: 0 } })
    for (let round = 1; round <= 5; round++) {
      const base = (await a.get(d.id)).version
      const r = await Promise.all([a.put(d.id, base, { by: 'a', round }).then(() => 'ok', (e) => e.status), b.put(d.id, base, { by: 'b', round }).then(() => 'ok', (e) => e.status)])
      expect(r.sort()).toEqual([409, 'ok'])
      expect((await a.get(d.id)).version).toBe(base + 1)
    }
  })
  it('an id that already exists is "taken", and a lock left behind by a computer that died is taken over', async () => {
    const { root, a } = await shared(); const d = diagram(); await a.create({ ...d, content: {} })
    expect(await status(a.create(d))).toBe(409)
    const lock = join(root, '.locks', d.id); await fs.mkdir(lock); const old = new Date(Date.now() - 5 * 60_000); await fs.utimes(lock, old, old)
    expect(await status(a.put(d.id, 1, { after: 'stale lock' }))).toBe('ok')
  })
  it('removing a diagram removes its zooms; removing a folder moves what was inside up; both are remembered as removed', async () => {
    const { a, b } = await shared()
    const top = randomUUID(), sub = randomUUID(), zoom = randomUUID(), zoom2 = randomUUID(), inFolder = randomUUID(), parentFolder = randomUUID(), folder = randomUUID()
    await a.create({ id: parentFolder, type: 'folder', name: 'P', meta: {} }); await a.create({ id: folder, type: 'folder', name: 'F', folderId: parentFolder, meta: {} })
    await a.create(diagram(top, { content: {} })); await a.create(diagram(zoom, { parentId: top, content: {} })); await a.create(diagram(zoom2, { parentId: zoom, content: {} }))
    await a.create(diagram(inFolder, { folderId: folder, content: {} })); await a.create(diagram(sub, { content: {} }))
    await b.remove(top)
    for (const g of [top, zoom, zoom2]) expect(await status(a.get(g))).toBe(410)
    expect(await status(a.get(sub))).toBe('ok')
    await a.remove(folder)
    expect(await status(b.get(folder))).toBe(410)
    expect((await b.get(inFolder)).folderId).toBe(parentFolder)
    const idx = (await a.index()).items; expect(idx.filter((i) => i.deletedAt).map((i) => i.id).sort()).toEqual([top, zoom, zoom2, folder].sort())
    expect(await status(a.remove(top))).toBe(404)
  })
  it('removals are forgotten after thirty days', async () => {
    const { root, a } = await shared(); const d = diagram(); await a.create({ ...d, content: {} }); await a.remove(d.id)
    expect((await a.index()).items).toHaveLength(1)
    const file = join(root, 'items', `${d.id}.json`); const it = JSON.parse(await fs.readFile(file, 'utf8')); it.deletedAt = Date.now() - 31 * 24 * 3600_000; await fs.writeFile(file, JSON.stringify(it))
    expect((await a.index()).items).toHaveLength(0)
  })
})

describe('when the folder is not there', () => {
  it('every call says "cannot be reached" and nothing is created in its place', async () => {
    const { root, a } = await shared(); const d = diagram(); await a.create({ ...d, content: {} })
    const away = `${root}-away`; dirs.push(away); await fs.rename(root, away)
    for (const call of [() => a.index(), () => a.get(d.id), () => a.put(d.id, 1, {}), () => a.create(diagram()), () => a.probe()]) expect(await status(call())).toBe('network')
    await expect(fs.stat(root)).rejects.toThrow() // a call never recreates the missing folder (an unmounted share would leave a ghost one)
    await fs.rename(away, root); expect(await status(a.get(d.id))).toBe('ok')
  })
  it('a folder without its marker, or a different sync folder than the one used before, is not used', async () => {
    const { root, a } = await shared(); await fs.rm(join(root, MARKER)); expect(await status(a.probe())).toBe('network')
    const other = await tmp(); const first = await prepareFolder(other)
    const wrong = new FolderRemote(other, () => 'x', () => randomUUID()); expect(await status(wrong.probe())).toBe('network')
    const right = new FolderRemote(other, () => 'x', () => first.id); expect(await status(right.probe())).toBe('ok')
  })
  it('an id that is not a UUID never becomes part of a path', async () => {
    const { a } = await shared()
    for (const id of ['../../etc/passwd', 'a/b', '..', '']) expect(await status(a.get(id))).toBe(400)
  })
})
