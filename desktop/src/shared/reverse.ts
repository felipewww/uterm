import { endsOf, type ErColumn, type ErDoc, type ErRelation, type ErTable } from './diagrams'

/** What a database says about one schema, before it is a data model. */
export interface RevColumn { name: string; type: string; nullable: boolean; pk: boolean; unique: boolean; auto: boolean; unsigned?: boolean; default: string | null }
export interface RevTable { name: string; columns: RevColumn[] }
/** One foreign key column; the columns of a composite key share `constraint`. */
export interface RevFk { constraint: string; table: string; column: string; refTable: string; refColumn: string }

export const MAX_MODEL_TABLES = 200
const COL_W = 360
const headH = 44
const rowH = 26

/** Related tables next to each other: walks the relations from the most connected table, so a cluster is drawn together. */
function order(tables: RevTable[], fks: RevFk[]): RevTable[] {
  const by = new Map(tables.map((t) => [t.name, t]))
  const links = new Map<string, Set<string>>(tables.map((t) => [t.name, new Set<string>()]))
  for (const f of fks) if (by.has(f.table) && by.has(f.refTable) && f.table !== f.refTable) { links.get(f.table)!.add(f.refTable); links.get(f.refTable)!.add(f.table) }
  const rank = [...tables].sort((a, b) => links.get(b.name)!.size - links.get(a.name)!.size || a.name.localeCompare(b.name))
  const seen = new Set<string>(); const out: RevTable[] = []
  for (const start of rank) {
    if (seen.has(start.name)) continue
    const queue = [start.name]; seen.add(start.name)
    while (queue.length) {
      const n = queue.shift()!; out.push(by.get(n)!)
      for (const m of [...links.get(n)!].sort((a, b) => links.get(b)!.size - links.get(a)!.size || a.localeCompare(b))) if (!seen.has(m)) { seen.add(m); queue.push(m) }
    }
  }
  return out
}

/** The data model of a schema: its tables with their columns, and a relation for each foreign key (parent 1 → child N, or 1:1 when the child's column is unique). */
export function schemaToModel(tables: RevTable[], fks: RevFk[]): ErDoc {
  const sorted = order(tables, fks)
  const perRow = Math.min(5, Math.max(1, Math.round(Math.sqrt(sorted.length * 1.2))))
  const ids = new Map<string, { t: string; cols: Map<string, string> }>()
  const out: ErTable[] = []
  let y = 60; let rowMax = 0
  sorted.forEach((t, i) => {
    const col = i % perRow
    if (col === 0 && i > 0) { y += rowMax + 70; rowMax = 0 }
    const tid = `t${i + 1}`
    const fkCols = new Set(fks.filter((f) => f.table === t.name).map((f) => f.column))
    const cols = new Map<string, string>()
    const columns = t.columns.map((c, j): ErColumn => {
      const id = `${tid}c${j + 1}`; cols.set(c.name, id)
      return {
        id, name: c.name.slice(0, 80), type: (c.type || 'text').slice(0, 60),
        ...(c.pk ? { pk: true, nn: true } : c.nullable ? {} : { nn: true }),
        ...(fkCols.has(c.name) ? { fk: true } : {}), ...(c.unique && !c.pk ? { unique: true } : {}),
        ...(c.auto ? { autoIncrement: true } : {}), ...(c.unsigned ? { unsigned: true } : {}),
        ...(c.default !== null && c.default !== '' ? { default: c.default.slice(0, 80) } : {})
      }
    })
    ids.set(t.name, { t: tid, cols })
    out.push({ id: tid, name: t.name.slice(0, 80), x: 60 + col * COL_W, y, columns })
    rowMax = Math.max(rowMax, headH + rowH * columns.length)
  })
  // composite keys: one relation per constraint, drawn from its first column
  const seen = new Set<string>(); const relations: ErRelation[] = []
  for (const f of fks) {
    const child = ids.get(f.table); const parent = ids.get(f.refTable)
    const k = `${f.table}\u0000${f.constraint}`
    if (!child || !parent || seen.has(k)) continue
    const cc = child.cols.get(f.column); const pc = parent.cols.get(f.refColumn)
    if (!cc || !pc) continue
    seen.add(k)
    const childCol = tables.find((t) => t.name === f.table)!.columns.find((c) => c.name === f.column)!
    const single = fks.filter((x) => x.table === f.table && x.constraint === f.constraint).length === 1
    relations.push({ id: `r${relations.length + 1}`, from: { table: parent.t, column: pc }, to: { table: child.t, column: cc }, ...endsOf(single && (childCol.unique || childCol.pk) ? '1:1' : '1:N') })
  }
  return { tables: out, relations }
}

/** Only the tables you picked; with `related`, also the tables they point to or that point to them (one step), so the relations are not left hanging. */
export function pickTables(tables: RevTable[], fks: RevFk[], names: string[] | undefined, related: boolean): { tables: RevTable[]; added: string[] } {
  if (!names) return { tables, added: [] }
  const want = new Set(names.filter((n) => tables.some((t) => t.name === n)))
  const added: string[] = []
  if (related) for (const f of fks) {
    if (want.has(f.table) && !want.has(f.refTable)) added.push(f.refTable)
    if (want.has(f.refTable) && !want.has(f.table)) added.push(f.table)
  }
  const extra = [...new Set(added)]
  for (const n of extra) want.add(n)
  return { tables: tables.filter((t) => want.has(t.name)), added: extra }
}
