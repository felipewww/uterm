import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalDb, SqliteCloudStore, SqliteDiagramStore } from '../src/main/db/sqliteStore'
import { CloudService } from '../src/main/cloud/service'

const clean: Array<() => unknown> = []
afterEach(async () => { for (const f of clean.splice(0).reverse()) await f() })
const flow = { nodes: [{ id: 'a', x: 0, y: 0, label: 'A' }], edges: [] }

async function setup() {
  const root = await fs.mkdtemp(join(tmpdir(), 'uterm-every-'))
  const db = new LocalDb(':memory:')
  const service = new CloudService({
    store: new SqliteCloudStore(db), secrets: { get: () => null, set: async () => true, remove: () => {}, persistent: () => true },
    openExternal: async () => {}, send: () => {}, platform: 'linux', appVersion: '0'
  })
  db.onChange((c) => service.sync.onLocalChange(c))
  clean.push(() => fs.rm(root, { recursive: true, force: true }), () => service.dispose())
  const files = async () => {
    const names = await fs.readdir(join(root, 'content')).catch(() => [] as string[])
    return (await Promise.all(names.map((n) => fs.readFile(join(root, 'content', n), 'utf8')))).join('\n')
  }
  return { root, service, files, diagrams: new SqliteDiagramStore(db) }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('how often the shared folder is looked at', () => {
  it('only on "Sync now": nothing is written until then, and what waited goes when asked', async () => {
    const { root, service, files, diagrams } = await setup()
    service.setFolderEvery(0)
    await service.useFolder(root)
    await wait(200)
    const d = diagrams.create({ name: 'D', folderId: null })
    diagrams.save(d.id, flow as never)
    await service.withFolder(() => service.sync.enable([d.id]))
    const sent = await files()
    expect(sent).toContain('"A"')

    diagrams.save(d.id, { ...flow, nodes: [...flow.nodes, { id: 'b', x: 1, y: 1, label: 'B' }] } as never)
    await wait(1600) // past the upload delay of an open folder
    expect(await files()).toBe(sent)
    expect(service.status().folderConn).toBe('offline')

    await service.syncNow()
    expect(await files()).toContain('"B"')
    expect(service.status().folderConn).toBe('offline') // closed again
    expect(service.status().links[d.id]?.state).toBe('synced')
  })

  it('keeps the choice, and an automatic interval sends by itself', async () => {
    const { root, service, files, diagrams } = await setup()
    expect(service.account().folderEvery).toBe(0) // manual unless the person chooses otherwise
    service.setFolderEvery(15)
    await service.useFolder(root)
    await wait(300)
    const d = diagrams.create({ name: 'D', folderId: null })
    diagrams.save(d.id, flow as never)
    await service.sync.enable([d.id])
    expect(await files()).toContain('"A"')
    expect(service.account().folderEvery).toBe(15)
  })
})
