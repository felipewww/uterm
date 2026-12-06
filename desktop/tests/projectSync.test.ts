import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalDb } from '../src/main/db/sqliteStore'
import { ProjectService } from '../src/main/projects/service'
import { SqliteProjectStore } from '../src/main/projects/store'
import { ProjectSync } from '../src/main/cloud/projectSync'
import { FolderRemote, prepareFolder } from '../src/main/cloud/folderRemote'

const tmp: string[] = []
const made: Array<{ close(): void }> = []
afterEach(() => { for (const m of made.splice(0)) m.close(); for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true }) })
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'ps-')); tmp.push(d); return d }

async function world() {
  const share = dir()
  await prepareFolder(share)
  const computer = () => {
    const projects = new ProjectService({ kbRoot: dir(), store: new SqliteProjectStore(new LocalDb(':memory:')), trash: async (p) => rmSync(p, { recursive: true, force: true }), changed: () => undefined })
    const notices: string[] = []
    const diagrams: string[] = []
    const sync = new ProjectSync({ target: 'folder', projects, api: new FolderRemote(share, () => 'dev'), online: () => true, syncDiagrams: (ids) => diagrams.push(...ids), say: (t) => notices.push(t), changed: () => undefined, debounceMs: 60_000 })
    projects.onRemoved = (id) => sync.removed(id)
    made.push({ close: () => { sync.dispose(); projects.close() } })
    return { projects, sync, notices, diagrams }
  }
  const a = computer(); const b = computer()
  const created = a.projects.create({ name: 'Shop' })
  const id = created.id
  a.projects.update({ id, sync: true })
  const kbA = created.kbPath!
  writeFileSync(join(kbA, 'auth.md'), 'v1')
  await a.sync.pass()
  /** The second computer gets the project and its documents, with no folder chosen. */
  const join_ = async () => { await b.sync.pass(); return b.projects.require(id).kbPath! }
  return { a, b, id, kbA, join: join_ }
}
const text = (p: string) => readFileSync(p, 'utf8')

describe('project sync between two computers', () => {
  it('brings the knowledge base over without asking for a folder', async () => {
    const w = await world()
    const kbB = await w.join()
    expect(w.b.projects.require(w.id)).toMatchObject({ name: 'Shop', dir: null, sync: true })
    expect(text(join(kbB, 'auth.md'))).toBe('v1')
    expect(existsSync(join(kbB, 'CONTEXT.md'))).toBe(true)
  })
  it('carries edits, renames and removals, and settles', async () => {
    const w = await world(); const kbB = await w.join()
    writeFileSync(join(kbB, 'auth.md'), 'v2 from B'); await w.b.sync.pass(); await w.a.sync.pass()
    expect(text(join(w.kbA, 'auth.md'))).toBe('v2 from B')
    renameSync(join(w.kbA, 'auth.md'), join(w.kbA, 'login.md')); await w.a.sync.pass(); await w.b.sync.pass()
    expect(readdirSync(kbB).sort()).toEqual(['CONTEXT.md', 'login.md'])
    rmSync(join(kbB, 'login.md')); await w.b.sync.pass(); await w.a.sync.pass()
    expect(existsSync(join(w.kbA, 'login.md'))).toBe(false)
    const before = w.a.projects.store.syncLinks('folder')
    await w.a.sync.pass(); await w.b.sync.pass(); await w.a.sync.pass()
    expect(w.a.projects.store.syncLinks('folder').map((l) => [l.id, l.version])).toEqual(before.map((l) => [l.id, l.version]))
    expect(w.a.sync.conflicts()).toEqual([])
  })
  it('never sends the removal of the entry document: it comes back', async () => {
    const w = await world(); const kbB = await w.join()
    rmSync(join(w.kbA, 'CONTEXT.md')); await w.a.sync.pass(); await w.b.sync.pass()
    expect(existsSync(join(kbB, 'CONTEXT.md'))).toBe(true)
    expect(existsSync(join(w.kbA, 'CONTEXT.md'))).toBe(true)
  })
  it('never overwrites a file changed on both sides', async () => {
    const w = await world(); const kbB = await w.join()
    writeFileSync(join(w.kbA, 'auth.md'), 'A wins?'); writeFileSync(join(kbB, 'auth.md'), 'B wins?')
    await w.a.sync.pass(); await w.b.sync.pass()
    expect(text(join(kbB, 'auth.md'))).toBe('B wins?')
    const [c] = w.b.sync.conflicts()
    expect(c).toMatchObject({ kind: 'doc', name: 'auth.md' })
    await w.b.sync.resolve(c!.id, 'cloud')
    expect(text(join(kbB, 'auth.md'))).toBe('A wins?')
    expect(text(join(kbB, 'auth (my copy).md'))).toBe('B wins?')
    expect(w.b.sync.conflicts()).toEqual([])
  })
  it('a folder that disappears removes nothing on the other side', async () => {
    const w = await world(); const kbB = await w.join()
    rmSync(w.kbA, { recursive: true }); await w.a.sync.pass(); await w.b.sync.pass()
    expect(text(join(kbB, 'auth.md'))).toBe('v1')
  })
  it('does not send a mass removal', async () => {
    const w = await world()
    for (let i = 0; i < 14; i++) writeFileSync(join(w.kbA, `n${i}.md`), `n${i}`)
    await w.a.sync.pass(); const kbB = await w.join()
    for (let i = 0; i < 14; i++) rmSync(join(w.kbA, `n${i}.md`))
    await w.a.sync.pass(); await w.b.sync.pass()
    expect(existsSync(join(kbB, 'n3.md'))).toBe(true)
    expect(w.a.notices.join()).toContain('not sent')
  })
  it('sends attachments only when asked to', async () => {
    const w = await world(); const kbB = await w.join()
    w.a.projects.kb(w.id).attach('p.png', Buffer.from([1, 2, 3])); await w.a.sync.pass(); await w.b.sync.pass()
    expect(existsSync(join(kbB, 'attachments', 'p.png'))).toBe(false)
    w.a.projects.update({ id: w.id, syncAttachments: true }); w.b.projects.update({ id: w.id, syncAttachments: true })
    await w.a.sync.pass(); await w.b.sync.pass()
    expect([...readFileSync(join(kbB, 'attachments', 'p.png'))]).toEqual([1, 2, 3])
  })
  it('merges project settings, and removing it here neither brings it back nor removes it there', async () => {
    const w = await world(); await w.join()
    w.a.projects.update({ id: w.id, name: 'Store' }); w.b.projects.update({ id: w.id, description: 'the shop' })
    const diagram = crypto.randomUUID(); w.b.projects.link(w.id, 'diagram', diagram, true)
    await w.a.sync.pass(); await w.b.sync.pass(); await w.a.sync.pass()
    expect(w.a.projects.require(w.id)).toMatchObject({ name: 'Store', description: 'the shop', diagramIds: [diagram] })
    expect(w.b.projects.require(w.id).name).toBe('Store')
    expect(w.a.diagrams).toContain(diagram)
    w.b.projects.remove(w.id); await w.b.sync.pass()
    expect(w.b.projects.list()).toEqual([])
    await w.a.sync.pass()
    expect(w.a.projects.list()).toHaveLength(1)
  })
})
