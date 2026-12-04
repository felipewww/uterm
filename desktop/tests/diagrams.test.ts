import { describe, expect, it } from 'vitest'
import { LocalDb, SqliteDiagramStore } from '../src/main/db/sqliteStore'
import { subtree, trail } from '../src/shared/diagrams'

const store = () => new SqliteDiagramStore(new LocalDb(':memory:'))
const doc = { nodes: [{ id: 'a', kind: 'step' as const, x: 1, y: 2, label: 'Receive event' }], edges: [] }

describe('diagram store', () => {
  it('saves and reads back a diagram', () => {
    const s = store(); const d = s.create({ name: 'Eligibility', folderId: null })
    s.save(d.id, doc)
    expect(s.get(d.id)?.doc).toEqual(doc)
  })
  it('a zoom belongs to its step, takes the parent project, and is created once per step', () => {
    const s = store(); const top = s.create({ name: 'Business', folderId: 'f1' })
    const a = s.create({ name: 'Worker', folderId: null, parentId: top.id, parentNodeId: 'a' })
    expect(a.folderId).toBe('f1')
    expect(s.create({ name: 'Other', folderId: null, parentId: top.id, parentNodeId: 'a' }).id).toBe(a.id)
    const b = s.create({ name: 'Tables', folderId: null, parentId: a.id, parentNodeId: 'x' })
    expect(trail(b.id, s.list()).map((d) => d.name)).toEqual(['Business', 'Worker', 'Tables'])
    expect(subtree(top.id, s.list())).toHaveLength(3)
  })
  it('removing a diagram removes its zooms but not its siblings', () => {
    const s = store(); const top = s.create({ name: 'A', folderId: null }); const other = s.create({ name: 'B', folderId: null })
    s.create({ name: 'A1', folderId: null, parentId: top.id, parentNodeId: 'n' })
    expect(s.remove(top.id)).toBe(2)
    expect(s.list().map((d) => d.id)).toEqual([other.id])
  })
  it('duplicates the diagram with its zooms, each still pointing at its own step', () => {
    const s = store(); const top = s.create({ name: 'A', folderId: 'f' }); s.save(top.id, doc)
    const z = s.create({ name: 'Zoom', folderId: null, parentId: top.id, parentNodeId: 'a' }); s.save(z.id, doc)
    const copy = s.duplicate(top.id, 'A copy')!
    expect(copy.id).not.toBe(top.id)
    const kids = s.list().filter((d) => d.parentId === copy.id)
    expect(kids).toHaveLength(1)
    expect(kids[0]!.parentNodeId).toBe('a')
    expect(kids[0]!.id).not.toBe(z.id)
    expect(s.get(kids[0]!.id)?.doc).toEqual(doc)
    expect(s.list()).toHaveLength(4)
  })
  it('moving to another project takes the zooms along', () => {
    const s = store(); const top = s.create({ name: 'A', folderId: 'f' }); const z = s.create({ name: 'Z', folderId: null, parentId: top.id, parentNodeId: 'a' })
    s.setFolder(top.id, 'g')
    expect(s.get(z.id)?.meta.folderId).toBe('g')
  })
  it('a damaged document opens empty', () => {
    const d = new LocalDb(':memory:'); const s = new SqliteDiagramStore(d); const m = s.create({ name: 'A', folderId: null })
    d.run('UPDATE diagrams SET doc = ? WHERE id = ?', '{oops', m.id)
    expect(s.get(m.id)?.doc).toEqual({ nodes: [], edges: [] })
  })
})
