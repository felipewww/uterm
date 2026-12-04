import { describe, expect, it } from 'vitest'
import { LocalDb, SqliteDiagramLibrary, SqliteDiagramStore } from '../src/main/db/sqliteStore'
import { cloneSelection, endsOf, migrateNode, normalizeRelation, relationKind, subtree, trail, type ErDoc } from '../src/shared/diagrams'
import { schemas } from '../src/shared/ipc'
import { TYPES, TYPE_GROUPS, formatType, keyMismatch, parseType, typeDef } from '../src/shared/columnTypes'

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

describe('elements', () => {
  it('old start and end become the terminal element, told apart by colour', () => {
    expect(migrateNode({ id: 'a', kind: 'start', x: 0, y: 0, label: 'Go' })).toMatchObject({ kind: 'terminal', color: 'green' })
    expect(migrateNode({ id: 'b', kind: 'end', x: 0, y: 0, label: 'Stop' })).toMatchObject({ kind: 'terminal', color: 'gray' })
    expect(migrateNode({ id: 'c', kind: 'end', x: 0, y: 0, label: 'Boom', color: 'red' })).toMatchObject({ kind: 'terminal', color: 'red' })
    expect(migrateNode({ id: 'd', kind: 'cloud-vm', x: 0, y: 0, label: 'VM' }).kind).toBe('cloud-vm')
  })
  it('a saved document keeps colours, columns and the ends of arrows', () => {
    const s = store(); const d = s.create({ name: 'ER', folderId: null })
    const doc = {
      nodes: [{ id: 'a', kind: 'table', x: 1, y: 2, label: 'users', color: 'teal', columns: [{ id: 'c1', name: 'id', type: 'uuid', key: 'pk' as const }] }],
      edges: [{ id: 'e', source: 'a', target: 'a', label: 'has', sourceHandle: 'c:c1:r', targetHandle: 'top', from: '1', to: '0..N' }]
    }
    s.save(d.id, doc)
    expect(s.get(d.id)?.doc).toEqual(doc)
    expect(schemas.diagramSave.safeParse({ id: d.id, doc }).success).toBe(true)
  })
  it('keeps the look and the size of an element, and only takes real colours', () => {
    const id = '00000000-0000-4000-8000-000000000001'
    const node = { id: 'a', kind: 'note', x: 0, y: 0, label: 'hi', width: 200, height: 100, style: { fill: '#112233', stroke: '#ff00aa', width: 2, line: 'dashed' as const } }
    expect(schemas.diagramSave.safeParse({ id, doc: { nodes: [node], edges: [] } }).success).toBe(true)
    expect(schemas.diagramSave.safeParse({ id, doc: { nodes: [{ ...node, style: { fill: 'url(javascript:1)' } }], edges: [] } }).success).toBe(false)
    expect(schemas.diagramSave.safeParse({ id, doc: { nodes: [{ ...node, width: 99999 }], edges: [] } }).success).toBe(false)
  })
  it('rejects ids and cardinalities that are not ours', () => {
    const id = '00000000-0000-4000-8000-000000000001'
    const node = { id: 'a', kind: 'bad kind!', x: 0, y: 0, label: '' }
    expect(schemas.diagramSave.safeParse({ id, doc: { nodes: [node], edges: [] } }).success).toBe(false)
    const edge = { id: 'e', source: 'a', target: 'b', label: '', from: '5' }
    expect(schemas.diagramSave.safeParse({ id, doc: { nodes: [], edges: [edge] } }).success).toBe(false)
  })
})

describe('copy and paste', () => {
  const doc = {
    nodes: [
      { id: 'a', kind: 'table', x: 10, y: 20, label: 'users', columns: [{ id: 'c1', name: 'id', type: 'uuid', key: 'pk' as const }] },
      { id: 'b', kind: 'cloud-bucket', x: 100, y: 20, label: 'Lambda', style: { fill: '#112233' } },
      { id: 'z', kind: 'step', x: 300, y: 300, label: 'left out' }
    ],
    edges: [
      { id: 'e1', source: 'a', target: 'b', label: 'calls', sourceHandle: 'c:c1:r', targetHandle: 'left', from: '1', to: 'N' },
      { id: 'e2', source: 'b', target: 'z', label: 'outside' }
    ]
  }
  let n = 0
  const fresh = (p: 'n' | 'e') => `${p}-new${n++}`
  it('copies the chosen elements and only the arrows between them, with new ids', () => {
    const c = cloneSelection(doc, new Set(['a', 'b']), fresh, 24, 24)
    expect(c.nodes.map((x) => [x.id, x.x, x.y])).toEqual([['n-new0', 34, 44], ['n-new1', 124, 44]])
    expect(c.edges).toHaveLength(1)
    expect(c.edges[0]).toMatchObject({ source: 'n-new0', target: 'n-new1', label: 'calls', sourceHandle: 'c:c1:r', from: '1', to: 'N' })
    expect(c.edges[0]!.id).not.toBe('e1')
  })
  it('the copy is its own: changing it leaves the original alone', () => {
    const c = cloneSelection(doc, new Set(['a']), fresh, 0, 0)
    c.nodes[0]!.columns![0]!.name = 'changed'
    expect(doc.nodes[0]!.columns![0]!.name).toBe('id')
  })
})

describe('library of own elements and imported icons', () => {
  const lib = () => new SqliteDiagramLibrary(new LocalDb(':memory:'))
  const ID1 = '00000000-0000-4000-8000-0000000000a1'
  const ID2 = '00000000-0000-4000-8000-0000000000a2'
  it('keeps, updates and removes entries', () => {
    const l = lib()
    l.save({ id: ID1, type: 'icon', name: 'logo', data: { svg: '<svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg>' } })
    l.save({ id: ID2, type: 'element', name: 'Cognito', data: { icon: 'ic-auth', color: 'red' } })
    l.save({ id: ID2, type: 'element', name: 'Cognito 2', data: { icon: `svg-${ID1}`, color: 'blue', style: { fill: '#112233' } } })
    expect(l.list().map((e) => [e.type, e.name])).toEqual([['icon', 'logo'], ['element', 'Cognito 2']])
    l.remove(ID1)
    expect(l.list()).toHaveLength(1)
  })
  it('only takes what the schema allows', () => {
    const ok = { id: ID2, type: 'element', name: 'X', data: { icon: 'ic-auth', color: 'red' } }
    expect(schemas.diagramLibSave.safeParse(ok).success).toBe(true)
    expect(schemas.diagramLibSave.safeParse({ ...ok, data: { icon: 'Bad Icon!', color: 'red' } }).success).toBe(false)
    expect(schemas.diagramLibSave.safeParse({ id: ID1, type: 'icon', name: 'x', data: { svg: 'not an svg at all, but long enough' } }).success).toBe(false)
    expect(schemas.diagramLibSave.safeParse({ id: ID1, type: 'icon', name: 'x', data: { svg: '<svg>' + 'a'.repeat(130000) } }).success).toBe(false)
  })
})

describe('data models (ER)', () => {
  const doc: ErDoc = {
    tables: [
      { id: 't1', name: 'users', x: 0, y: 0, columns: [{ id: 'c1', name: 'id', type: 'uuid', pk: true, nn: true }, { id: 'c2', name: 'email', type: 'varchar(120)', unique: true }] },
      { id: 't2', name: 'orders', x: 300, y: 0, columns: [{ id: 'c3', name: 'id', type: 'uuid', pk: true }, { id: 'c4', name: 'user_id', type: 'uuid', fk: true, nn: true }] },
      { id: 't3', name: 'tags', x: 0, y: 300, columns: [] }
    ],
    relations: [{ id: 'r1', from: { table: 't1', column: 'c1' }, to: { table: 't2', column: 'c4' }, fromEnd: 'one', toEnd: 'many' }]
  }
  it('is created with the kind asked for, saved and read back as the same structure', () => {
    const s = store(); const d = s.create({ name: 'Model', folderId: null, kind: 'er' })
    expect(d.kind).toBe('er')
    expect(s.get(d.id)?.doc).toEqual({ tables: [], relations: [] })
    s.save(d.id, doc)
    expect(s.get(d.id)?.doc).toEqual(doc)
    expect(schemas.diagramSave.safeParse({ id: d.id, doc }).success).toBe(true)
  })
  it('a flow is still a flow and a copy keeps the kind', () => {
    const s = store(); const f = s.create({ name: 'Flow', folderId: null }); const m = s.create({ name: 'Model', folderId: null, kind: 'er' })
    expect(f.kind).toBe('flow')
    expect(s.duplicate(m.id, 'Model copy')?.kind).toBe('er')
    expect(s.duplicate(f.id, 'Flow copy')?.kind).toBe('flow')
  })
  it('names the relationship from its two ends', () => {
    expect(relationKind({ fromEnd: 'one', toEnd: 'many' })).toBe('1:N')
    expect(relationKind({ fromEnd: 'many', toEnd: 'one' })).toBe('N:1')
    expect(relationKind({ fromEnd: 'many', toEnd: 'many' })).toBe('N:M')
    expect(relationKind({ fromEnd: 'one', toEnd: 'one' })).toBe('1:1')
    for (const k of ['1:1', '1:N', 'N:1', 'N:M'] as const) expect(relationKind(endsOf(k))).toBe(k)
  })
  it('rejects ends and sizes that are not ours', () => {
    const id = '00000000-0000-4000-8000-000000000001'
    const bad = { tables: [], relations: [{ id: 'r', from: { table: 'a' }, to: { table: 'b' }, fromEnd: 'few', toEnd: 'many' }] }
    expect(schemas.diagramSave.safeParse({ id, doc: bad }).success).toBe(false)
    const huge = { tables: [{ id: 't', name: 'x', x: 0, y: 0, columns: Array.from({ length: 201 }, (_, i) => ({ id: `c${i}`, name: 'a', type: 'int' })) }], relations: [] }
    expect(schemas.diagramSave.safeParse({ id, doc: huge }).success).toBe(false)
  })
})

describe('column types', () => {
  it('offers whole numbers (that can auto increment), decimals, text, binary, dates and the rest', () => {
    expect(TYPE_GROUPS.length).toBeGreaterThanOrEqual(6)
    for (const t of ['tinyint', 'int', 'bigint', 'decimal', 'varchar', 'text', 'boolean', 'uuid', 'json', 'timestamp', 'date', 'enum']) expect(typeDef(t), t).toBeTruthy()
    expect(typeDef('int')?.integer).toBe(true)
    expect(typeDef('varchar')?.integer).toBeFalsy()
    expect(new Set(TYPES.map((t) => t.id)).size).toBe(TYPES.length) // no type listed twice
  })
  it('takes a type apart and puts it back together', () => {
    expect(parseType('varchar(255)')).toEqual({ base: 'varchar', params: '255', known: true })
    expect(parseType('DECIMAL( 10, 2 )')).toEqual({ base: 'decimal', params: '10,2', known: true })
    expect(parseType('int')).toEqual({ base: 'int', params: '', known: true })
    expect(parseType("enum('a','b')")).toMatchObject({ base: 'enum', params: "'a','b'" })
    expect(parseType('citext').known).toBe(false)
    expect(formatType('varchar', '120')).toBe('varchar(120)')
    expect(formatType('int', '')).toBe('int')
    expect(formatType(parseType('numeric(8,3)').base, parseType('numeric(8,3)').params)).toBe('numeric(8,3)')
  })
})

describe('foreign key types', () => {
  it('refuses a key of another type, allows the same type with another length', () => {
    expect(keyMismatch({ type: 'uuid' }, { type: 'varchar(36)' })).toMatch(/uuid cannot point at varchar/)
    expect(keyMismatch({ type: 'uuid' }, { type: 'uuid' })).toBeNull()
    expect(keyMismatch({ type: 'varchar(50)' }, { type: 'varchar(255)' })).toBeNull()
    expect(keyMismatch({ type: 'integer' }, { type: 'int' })).toBeNull()
    expect(keyMismatch({ type: 'int' }, { type: 'bigint' })).not.toBeNull()
    expect(keyMismatch({ type: 'int', unsigned: true }, { type: 'int' })).toMatch(/unsigned/)
    expect(keyMismatch({ type: '' }, { type: 'int' })).toBeNull()
  })
})

describe('table width', () => {
  it('keeps a widened table and refuses an absurd width', () => {
    const s = store()
    const m = s.create({ name: 'Wide', folderId: null, kind: 'er' })
    const doc: ErDoc = { tables: [{ id: 't', name: 'a', x: 0, y: 0, w: 400, columns: [] }], relations: [] }
    expect(schemas.diagramSave.safeParse({ id: m.id, doc }).success).toBe(true)
    s.save(m.id, doc)
    expect((s.get(m.id)!.doc as ErDoc).tables[0]!.w).toBe(400)
    expect(schemas.diagramSave.safeParse({ id: m.id, doc: { ...doc, tables: [{ ...doc.tables[0]!, w: 50 }] } }).success).toBe(false)
  })
})

describe('many to one lines', () => {
  it('are turned around into one to many', () => {
    const r = { id: 'r', from: { table: 'orders', column: 'user_id' }, to: { table: 'users', column: 'id' }, fromEnd: 'many' as const, toEnd: 'one' as const }
    expect(normalizeRelation(r)).toEqual({ id: 'r', from: { table: 'users', column: 'id' }, to: { table: 'orders', column: 'user_id' }, fromEnd: 'one', toEnd: 'many' })
    const ok = { ...r, fromEnd: 'one' as const, toEnd: 'many' as const }
    expect(normalizeRelation(ok)).toBe(ok)
  })
})

describe('ON DELETE / ON UPDATE', () => {
  const rel = { id: 'r', from: { table: 'a', column: 'x' }, to: { table: 'b', column: 'y' }, fromEnd: 'one', toEnd: 'many', onDelete: 'cascade', onUpdate: 'set null' }
  const id = '00000000-0000-4000-8000-000000000002'
  it('are kept with the relationship and only the known actions are accepted', () => {
    const s = store(); const m = s.create({ name: 'Actions', folderId: null, kind: 'er' })
    const doc = { tables: [], relations: [rel] } as unknown as ErDoc
    expect(schemas.diagramSave.safeParse({ id, doc }).success).toBe(true)
    s.save(m.id, doc)
    expect((s.get(m.id)!.doc as ErDoc).relations[0]).toMatchObject({ onDelete: 'cascade', onUpdate: 'set null' })
    expect(schemas.diagramSave.safeParse({ id, doc: { tables: [], relations: [{ ...rel, onDelete: 'explode' }] } }).success).toBe(false)
  })
  it('survive turning a many-to-one line around', () => {
    const r = { id: 'r', from: { table: 'b', column: 'y' }, to: { table: 'a', column: 'x' }, fromEnd: 'many' as const, toEnd: 'one' as const, onDelete: 'cascade' as const }
    expect(normalizeRelation(r)).toMatchObject({ from: { table: 'a' }, fromEnd: 'one', toEnd: 'many', onDelete: 'cascade' })
  })
})

describe('domain tables', () => {
  const id = '00000000-0000-4000-8000-000000000003'
  const table = { id: 't', name: 'status', x: 0, y: 0, domain: true, columns: [{ id: 'c1', name: 'id', type: 'int' }, { id: 'c2', name: 'label', type: 'text' }], seed: [{ c1: '1', c2: 'Open' }, { c1: '2', c2: 'Closed' }] }
  it('keep the flag and the seed rows, and refuse an oversized seed', () => {
    const s = store(); const m = s.create({ name: 'Domain', folderId: null, kind: 'er' })
    const doc = { tables: [table], relations: [] } as unknown as ErDoc
    expect(schemas.diagramSave.safeParse({ id, doc }).success).toBe(true)
    s.save(m.id, doc)
    expect((s.get(m.id)!.doc as ErDoc).tables[0]).toMatchObject({ domain: true, seed: [{ c1: '1', c2: 'Open' }, { c1: '2', c2: 'Closed' }] })
    const many = { tables: [{ ...table, seed: Array.from({ length: 501 }, () => ({ c1: '1' })) }], relations: [] }
    expect(schemas.diagramSave.safeParse({ id, doc: many }).success).toBe(false)
    const long = { tables: [{ ...table, seed: [{ c1: 'x'.repeat(401) }] }], relations: [] }
    expect(schemas.diagramSave.safeParse({ id, doc: long }).success).toBe(false)
  })
})

describe('arrow shapes', () => {
  const id = '00000000-0000-4000-8000-000000000004'
  const doc = (shape?: string) => ({ nodes: [{ id: 'a', kind: 'step', x: 0, y: 0, label: 'A' }, { id: 'b', kind: 'step', x: 100, y: 0, label: 'B' }], edges: [{ id: 'e', source: 'a', target: 'b', label: '', ...(shape ? { shape } : {}) }] })
  it('keep the chosen line style, and refuse an unknown one', () => {
    const s = store(); const m = s.create({ name: 'Flow', folderId: null })
    expect(schemas.diagramSave.safeParse({ id, doc: doc('curve') }).success).toBe(true)
    expect(schemas.diagramSave.safeParse({ id, doc: doc('zigzag') }).success).toBe(false)
    s.save(m.id, doc('round') as never)
    expect((s.get(m.id)!.doc as { edges: Array<{ shape?: string }> }).edges[0]!.shape).toBe('round')
  })

  it('keep the stroke of an arrow, and refuse an unknown one', () => {
    const base = doc()
    expect(schemas.diagramSave.safeParse({ id, doc: { ...base, edges: [{ ...base.edges[0]!, stroke: 'dotted' }] } }).success).toBe(true)
    expect(schemas.diagramSave.safeParse({ id, doc: { ...base, edges: [{ ...base.edges[0]!, stroke: 'wavy' }] } }).success).toBe(false)
  })
  it('keep the chosen ends of an arrow, and refuse an unknown one', () => {
    const base = doc()
    expect(schemas.diagramSave.safeParse({ id, doc: { ...base, edges: [{ ...base.edges[0]!, tail: 'circle', head: 'square' }] } }).success).toBe(true)
    expect(schemas.diagramSave.safeParse({ id, doc: { ...base, edges: [{ ...base.edges[0]!, head: 'diamond' }] } }).success).toBe(false)
  })
  it('keep an arrow color and the diagram line color, and refuse a malformed one', () => {
    const base = doc()
    const ok = { ...base, lineColor: '#ff8800', edges: [{ ...base.edges[0]!, color: '#33aaff' }] }
    expect(schemas.diagramSave.safeParse({ id, doc: ok }).success).toBe(true)
    expect(schemas.diagramSave.safeParse({ id, doc: { ...base, lineColor: 'orange' } }).success).toBe(false)
    expect(schemas.diagramSave.safeParse({ id, doc: { ...base, edges: [{ ...base.edges[0]!, color: 'red' }] } }).success).toBe(false)
    const s = store(); const m = s.create({ name: 'Flow', folderId: null })
    s.save(m.id, ok as never)
    const got = s.get(m.id)!.doc as { lineColor?: string; edges: Array<{ color?: string }> }
    expect(got.lineColor).toBe('#ff8800'); expect(got.edges[0]!.color).toBe('#33aaff')
  })
})

describe('motion', () => {
  const id = '00000000-0000-4000-8000-000000000005'
  const doc = (node: object, edge: object) => ({ nodes: [{ id: 'a', kind: 'step', x: 0, y: 0, label: 'A', ...node }, { id: 'b', kind: 'step', x: 100, y: 0, label: 'B' }], edges: [{ id: 'e', source: 'a', target: 'b', label: '', ...edge }] })
  it('keep an element effect and an arrow flow, and refuse nonsense', () => {
    const ok = doc({ fx: { type: 'bounce', seconds: 1.5, every: 4 } }, { flow: { dir: 'both', seconds: 2, every: 0, dots: 3, color: '#33aaff' } })
    expect(schemas.diagramSave.safeParse({ id, doc: ok }).success).toBe(true)
    expect(schemas.diagramSave.safeParse({ id, doc: doc({ fx: { type: 'explode', seconds: 1, every: 0 } }, {}) }).success).toBe(false)
    expect(schemas.diagramSave.safeParse({ id, doc: doc({}, { flow: { dir: 'forward', seconds: 2, every: 0, dots: 9 } }) }).success).toBe(false)
    expect(schemas.diagramSave.safeParse({ id, doc: doc({ fx: { type: 'spin', seconds: 0, every: 0 } }, {}) }).success).toBe(false)
    const s = store(); const m = s.create({ name: 'Flow', folderId: null })
    s.save(m.id, ok as never)
    const got = s.get(m.id)!.doc as { nodes: Array<{ fx?: { type: string } }>; edges: Array<{ flow?: { dots: number } }> }
    expect(got.nodes[0]!.fx!.type).toBe('bounce'); expect(got.edges[0]!.flow!.dots).toBe(3)
  })
})
