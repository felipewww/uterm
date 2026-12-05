import { newTableProblem, quoteIdent, type DbDriver, type NewColumn } from './databases'

/** A column as the table editor holds it: `orig` is the name it has in the database (absent for a column added here). */
export interface EditColumn extends NewColumn { orig?: string; dropped?: boolean }
export const FK_ACTIONS = ['NO ACTION', 'RESTRICT', 'CASCADE', 'SET NULL', 'SET DEFAULT'] as const
export type FkAction = (typeof FK_ACTIONS)[number]
/** A foreign key as the editor holds it: pairs of (column here → column there). `orig` is its name in the database (absent for one made here). */
export interface EditFk { orig?: string; name: string; pairs: Array<{ col: string; ref: string }>; refSchema: string; refTable: string; onDelete: FkAction; onUpdate: FkAction; dropped?: boolean }
const NAME_OK = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/
const fkSame = (a: EditFk, b: EditFk): boolean => a.name === b.name && a.refSchema === b.refSchema && a.refTable === b.refTable && a.onDelete === b.onDelete && a.onUpdate === b.onUpdate && a.pairs.length === b.pairs.length && a.pairs.every((p, i) => p.col === b.pairs[i]!.col && p.ref === b.pairs[i]!.ref)
export const fkChanged = (c: EditFk, o: EditFk | undefined): boolean => !o || !fkSame(c, o)
/** What is wrong with the foreign keys you typed, or null. `columns` are the names the table will have. */
export function fkProblem(original: EditFk[], edited: EditFk[], columns: string[], origToNow: Map<string, string> = new Map()): string | null {
  const names = new Set<string>()
  for (const f of edited.filter((x) => !x.dropped)) {
    const o = f.orig ? original.find((x) => x.name === f.orig) : undefined
    if (!fkChanged(f, o)) {
      names.add(f.name.toLowerCase())
      const lost = f.pairs.find((p) => origToNow.size && !origToNow.has(p.col))
      if (lost) return `${f.name} uses ${lost.col}, which is being dropped: drop the foreign key too.`
      continue
    }
    if (!NAME_OK.test(f.name.trim())) return `The foreign key name ${f.name.trim() ? `"${f.name.trim()}"` : '(empty)'} is not usable: letters, digits and _, not starting with a digit.`
    if (names.has(f.name.trim().toLowerCase())) return `Two foreign keys are called ${f.name.trim()}.`
    names.add(f.name.trim().toLowerCase())
    if (!f.refTable.trim() || !f.refSchema.trim()) return `${f.name}: choose the table it points to.`
    if (!f.pairs.length) return `${f.name}: pick at least one column.`
    for (const p of f.pairs) {
      if (!p.col || !p.ref) return `${f.name}: every column needs the column it points to.`
      if (!columns.some((c) => c.toLowerCase() === p.col.toLowerCase())) return `${f.name}: the table has no column ${p.col}.`
    }
    if (!FK_ACTIONS.includes(f.onDelete) || !FK_ACTIONS.includes(f.onUpdate)) return `${f.name}: unknown action.`
  }
  return null
}
export interface Step { sql: string; /** loses data or may be refused by the server: the review says so */ risky: boolean; why?: string }

const same = (a: EditColumn, b: EditColumn): boolean => a.name === b.name && a.type.trim().toLowerCase() === b.type.trim().toLowerCase() && a.notNull === b.notNull && a.pk === b.pk && a.auto === b.auto && a.default.trim() === b.default.trim()
const isChanged = (c: EditColumn, o: EditColumn | undefined): boolean => !o || !same(c, o)

/** What is wrong with the edit, or null. Only what was typed here is checked (a default read from the database may be any expression). */
export function alterProblem(original: EditColumn[], edited: EditColumn[], table: string): string | null {
  if (!table.trim()) return 'The table needs a name.'
  const live = edited.filter((c) => !c.dropped)
  if (!live.length) return 'A table needs at least one column. Drop the table with SQL if that is what you want.'
  const byOrig = new Map(original.map((c) => [c.name, c]))
  for (const c of live) {
    const o = c.orig ? byOrig.get(c.orig) : undefined
    const probe: NewColumn = { ...c, type: !o || c.type.trim().toLowerCase() !== o.type.trim().toLowerCase() ? c.type : 'int', default: !o || c.default.trim() !== o.default.trim() ? c.default : '', auto: c.auto && (!o || !o.auto) ? c.auto : false }
    const p = newTableProblem(table, [probe])
    if (p && !/at least one/.test(p)) return p.replace(/^(Every column needs a name\.)$/, '$1')
  }
  const names = new Set<string>()
  for (const c of live) { const k = c.name.trim().toLowerCase(); if (!k) return 'Every column needs a name.'; if (names.has(k)) return `Two columns are called ${c.name.trim()}.`; names.add(k) }
  return null
}

/** The statements that take the table from `original` to `edited`, in the order to run them. Every name is quoted. */
export function alterSteps(driver: DbDriver, schema: string, table: string, newName: string, original: EditColumn[], edited: EditColumn[], pkName: string | null, origFks: EditFk[] = [], editedFks: EditFk[] = []): Step[] {
  const q = (n: string) => quoteIdent(driver, n.trim())
  const T = `${q(schema)}.${q(table)}`
  const out: Step[] = []
  const byOrig = new Map(original.map((c) => [c.name, c]))
  const kept = edited.filter((c) => !c.dropped)
  const gone = original.filter((o) => edited.some((c) => c.dropped && c.orig === o.name) || !edited.some((c) => c.orig === o.name))
  const origPk = original.filter((c) => c.pk).map((c) => c.name)
  const newPk = kept.filter((c) => c.pk).map((c) => c.name.trim())
  const pkChanged = origPk.join('\u0000') !== kept.filter((c) => c.pk).map((c) => c.orig ?? '\u0001new').join('\u0000') || kept.some((c) => c.pk && c.orig && c.orig !== c.name.trim())

  const colDef = (c: EditColumn): string => {
    const parts = [q(c.name), c.type.trim()]
    if (c.auto) parts.push(driver === 'postgres' ? 'GENERATED BY DEFAULT AS IDENTITY' : 'AUTO_INCREMENT')
    if (c.notNull || c.pk) parts.push('NOT NULL')
    if (c.default.trim() && !c.auto) parts.push(`DEFAULT ${c.default.trim()}`)
    return parts.join(' ')
  }

  // foreign keys that go (or are rebuilt) leave first, so the columns they use can change
  const fkGone = origFks.filter((o) => { const e = editedFks.find((x) => x.orig === o.name); return !e || e.dropped || fkChanged(e, o) })
  for (const o of fkGone) out.push({ sql: driver === 'postgres' ? `ALTER TABLE ${T} DROP CONSTRAINT ${q(o.name)};` : `ALTER TABLE ${T} DROP FOREIGN KEY ${q(o.name)};`, risky: false })
  // MySQL refuses to drop a key whose column counts up by itself: that column stops counting first (and is compared as such below)
  const stripped = new Set<string>()
  if (driver === 'mysql' && pkChanged) for (const o of original) if (o.pk && o.auto) { stripped.add(o.name); out.push({ sql: `ALTER TABLE ${T} CHANGE COLUMN ${q(o.name)} ${q(o.name)} ${o.type.trim()} NOT NULL;`, risky: false, why: `${o.name} stops counting up by itself (MySQL requires it before the key can change)` }) }
  // primary key first out of the way, so a column that was in it can be dropped or changed
  if (pkChanged && origPk.length) out.push({ sql: driver === 'postgres' ? `ALTER TABLE ${T} DROP CONSTRAINT ${q(pkName ?? `${table}_pkey`)};` : `ALTER TABLE ${T} DROP PRIMARY KEY;`, risky: true, why: 'the old primary key goes away' })
  for (const o of gone) out.push({ sql: `ALTER TABLE ${T} DROP COLUMN ${q(o.name)};`, risky: true, why: `the data of ${o.name} is lost` })

  for (const c of kept) {
    const o0 = c.orig ? byOrig.get(c.orig) : undefined
    const o = o0 && stripped.has(o0.name) ? { ...o0, auto: false } : o0
    if (!o) { out.push({ sql: `ALTER TABLE ${T} ADD COLUMN ${colDef(c)};`, risky: false }); continue }
    if (!isChanged(c, o)) continue
    const renamed = c.name.trim() !== o.name
    if (driver === 'mysql') {
      const modified = c.type.trim().toLowerCase() !== o.type.trim().toLowerCase() || c.notNull !== o.notNull || c.auto !== o.auto || c.default.trim() !== o.default.trim() || (c.pk && !o.pk)
      if (renamed || modified) out.push({ sql: `ALTER TABLE ${T} CHANGE COLUMN ${q(o.name)} ${colDef(c)};`, risky: c.type.trim().toLowerCase() !== o.type.trim().toLowerCase(), why: c.type.trim().toLowerCase() !== o.type.trim().toLowerCase() ? `${o.name}: the values are converted to ${c.type.trim()}` : undefined })
      continue
    }
    if (renamed) out.push({ sql: `ALTER TABLE ${T} RENAME COLUMN ${q(o.name)} TO ${q(c.name)};`, risky: false })
    const col = q(c.name)
    if (c.type.trim().toLowerCase() !== o.type.trim().toLowerCase()) out.push({ sql: `ALTER TABLE ${T} ALTER COLUMN ${col} TYPE ${c.type.trim()} USING ${col}::${c.type.trim()};`, risky: true, why: `${o.name}: the values are converted to ${c.type.trim()}, and the server refuses if some do not fit` })
    const nn = c.notNull || c.pk; const onn = o.notNull || o.pk
    if (nn !== onn && !c.pk) out.push({ sql: `ALTER TABLE ${T} ALTER COLUMN ${col} ${nn ? 'SET' : 'DROP'} NOT NULL;`, risky: nn, why: nn ? `${o.name}: refused if some rows are empty` : undefined })
    if (c.default.trim() !== o.default.trim() && !c.auto) out.push({ sql: c.default.trim() ? `ALTER TABLE ${T} ALTER COLUMN ${col} SET DEFAULT ${c.default.trim()};` : `ALTER TABLE ${T} ALTER COLUMN ${col} DROP DEFAULT;`, risky: false })
    if (c.auto !== o.auto) out.push({ sql: c.auto ? `ALTER TABLE ${T} ALTER COLUMN ${col} ADD GENERATED BY DEFAULT AS IDENTITY;` : `ALTER TABLE ${T} ALTER COLUMN ${col} DROP IDENTITY IF EXISTS;`, risky: false })
  }
  if (pkChanged && newPk.length) out.push({ sql: `ALTER TABLE ${T} ADD PRIMARY KEY (${newPk.map(q).join(', ')});`, risky: true, why: 'refused if the values repeat or are empty' })
  for (const f of editedFks) {
    if (f.dropped) continue
    const o = f.orig ? origFks.find((x) => x.name === f.orig) : undefined
    if (o && !fkChanged(f, o)) continue
    const cols = f.pairs.map((p) => q(p.col)).join(', '); const refs = f.pairs.map((p) => q(p.ref)).join(', ')
    out.push({ sql: `ALTER TABLE ${T} ADD CONSTRAINT ${q(f.name)} FOREIGN KEY (${cols}) REFERENCES ${q(f.refSchema)}.${q(f.refTable)} (${refs}) ON DELETE ${f.onDelete} ON UPDATE ${f.onUpdate};`, risky: true, why: `${f.name}: refused if some rows point at something that does not exist` })
  }
  if (newName.trim() && newName.trim() !== table) out.push({ sql: driver === 'postgres' ? `ALTER TABLE ${T} RENAME TO ${q(newName)};` : `RENAME TABLE ${T} TO ${q(schema)}.${q(newName)};`, risky: false })
  return out
}
