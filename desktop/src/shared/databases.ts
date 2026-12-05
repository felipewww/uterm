/** The database module: connections to a PostgreSQL or MySQL server, what is in them, and the result of a query. */
export const DB_DRIVERS = ['postgres', 'mysql'] as const
export type DbDriver = (typeof DB_DRIVERS)[number]
export const DRIVER_LABEL: Record<DbDriver, string> = { postgres: 'PostgreSQL', mysql: 'MySQL' }
export const DEFAULT_PORT: Record<DbDriver, number> = { postgres: 5432, mysql: 3306 }

/** A saved connection. The password is never here: it lives in the encrypted key store, and `hasPassword` only says whether there is one. */
export interface DbConnection {
  id: string; name: string; driver: DbDriver; host: string; port: number; database: string; user: string
  ssl: boolean
  /** Refuses anything that writes: the session itself is read-only on the server. */
  readOnly: boolean
  hasPassword: boolean
  createdAt: number
}
export interface DbConnectionInput {
  name: string; driver: DbDriver; host: string; port: number; database: string; user: string; ssl: boolean; readOnly: boolean
  /** Typed in the form; left out (undefined) to keep the saved one, empty to remove it. */
  password?: string
}

export interface DbTable { name: string; kind: 'table' | 'view' }
export interface DbSchema { name: string; tables: DbTable[] }
export interface DbColumn { name: string; type: string; nullable: boolean; pk: boolean }

/** One line of the history of a connection: what was run, when, and how it went. */
export interface DbHistoryItem { id: number; sql: string; at: number; ms: number | null; rows: number | null; error: string | null }
export const HISTORY_PER_CONNECTION = 500

/** Queries are light for now: this many rows at most, and none run for longer than the time limit. */
export const MAX_ROWS = 1000
export const QUERY_SECONDS = 30
/** Rows shown when the query has no LIMIT of its own. Write a LIMIT to see more (up to MAX_ROWS). */
export const DEFAULT_ROWS = 100
export interface DbResult {
  columns: string[]
  rows: unknown[][]
  /** The query had more rows than `cap`: the rest were left out. */
  truncated: boolean
  /** How many rows this result could hold: DEFAULT_ROWS, or MAX_ROWS when the query has its own LIMIT. */
  cap?: number
  ms: number
  /** For a statement that writes: how many rows it changed. */
  affected: number | null
  command: string
}

/** True for a DELETE or UPDATE that has no WHERE: the one mistake worth asking about before it runs. */
export function isRiskyWrite(sql: string): boolean {
  return clean(sql).split(';').some((part) => {
    const p = part.trim().toLowerCase()
    return /^(delete\s+from|update)\s/.test(p) && !/\swhere\s/.test(p)
  })
}

const clean = (sql: string): string => sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, "''")
const IDENT = /"[^"]+"|`[^`]+`|\[[^\]]+\]|[\w$]+/g
const unquote = (n: string): string => n.replace(/^["`[]|["`\]]$/g, '')

/**
 * Where each statement of a script starts and ends: a statement ends at a `;` that is not inside a string, a quoted name, a comment or a
 * `$$` block (PostgreSQL). The `;` belongs to its statement. Text with only comments between two `;` is not a statement.
 */
export function statementRanges(sql: string): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = []
  let start = -1
  let real = false // the statement so far has more than comments
  const n = sql.length
  const close = (end: number) => { if (start >= 0 && real) out.push({ from: start, to: end }); start = -1; real = false }
  for (let i = 0; i < n; i++) {
    const c = sql[i]!
    const two = sql.slice(i, i + 2)
    if (/\s/.test(c)) continue
    // a comment never starts a statement: the one before a query is left out of it
    if (two === '--') { const e = sql.indexOf('\n', i); i = e < 0 ? n : e; continue }
    if (two === '/*') { const e = sql.indexOf('*/', i + 2); i = e < 0 ? n : e + 1; continue }
    if (start < 0) start = i
    real = true
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < n) { if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue } break } j++ }
      i = j; continue
    }
    if (c === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))
      if (tag) { const e = sql.indexOf(tag[0], i + tag[0].length); i = e < 0 ? n : e + tag[0].length - 1; continue }
    }
    if (c === ';') close(i + 1)
  }
  close(n)
  return out.map((r) => ({ from: r.from, to: sql.slice(r.from, r.to).replace(/\s+$/, '').length + r.from }))
}
/** The statement the cursor is in (or just after its `;`); between two statements, the one before. Null when there is none. */
export function statementAt(sql: string, pos: number): { from: number; to: number; text: string } | null {
  const rs = statementRanges(sql)
  if (!rs.length) return null
  const hit = rs.find((r) => pos >= r.from && pos <= r.to) ?? [...rs].reverse().find((r) => r.to < pos) ?? rs[0]!
  return { ...hit, text: sql.slice(hit.from, hit.to) }
}

/** The table of the first FROM of a query, and the schema in front of it when there is one (`public."users"` -> public, users). */
export function fromRef(sql: string): { schema: string | null; table: string } | null {
  const m = /\bfrom\s+((?:(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[\w$]+)\s*\.\s*)*)("[^"]+"|`[^`]+`|\[[^\]]+\]|[\w$]+)/i.exec(clean(sql))
  if (!m) return null
  const table = unquote(m[2]!)
  if (!table) return null
  const quals = (m[1] ?? '').match(IDENT) ?? []
  return { schema: quals.length ? unquote(quals[quals.length - 1]!) : null, table }
}
/** The table after the first FROM of a query, without its schema or quotes. Null when there is none. */
export function fromTable(sql: string): string | null { return fromRef(sql)?.table ?? null }

/** How many rows a query may bring back: DEFAULT_ROWS, unless it has a LIMIT of its own (not one inside a subquery), then up to MAX_ROWS. */
export function rowCap(sql: string): number {
  let t = clean(sql)
  for (let prev = ''; prev !== t;) { prev = t; t = t.replace(/\([^()]*\)/g, ' ') } // leave out what is inside parentheses
  return /\blimit\b|\bfetch\s+(?:first|next)\b/i.test(t) ? MAX_ROWS : DEFAULT_ROWS
}

/** The rows as CSV text (RFC 4180: comma, CRLF, quotes doubled). NULL is an empty field. */
export function toCsv(columns: string[], rows: unknown[][]): string {
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return ''
    const t = String(v)
    return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
  }
  return [columns, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'
}

/** A table a statement reads or writes, with the name it goes by in that statement (its alias) and the columns it has. */
export interface ScopeTable { schema: string; table: string; alias: string | null; columns: string[] }
const NOT_ALIAS = new Set(['where', 'join', 'on', 'left', 'right', 'inner', 'outer', 'full', 'cross', 'natural', 'group', 'order', 'limit', 'offset', 'union', 'intersect', 'except', 'set', 'using', 'having', 'values', 'returning', 'window', 'fetch', 'for', 'lateral', 'select', 'as'])
/**
 * The tables named after FROM, JOIN, UPDATE or INTO in one statement, found in `names` (schema -> table -> columns). A table with no schema is
 * looked up in `defaultSchema` first, then anywhere. Case does not matter, so `Users` finds `users`.
 */
export function tablesInScope(statement: string, names: Record<string, Record<string, string[]>>, defaultSchema?: string): ScopeTable[] {
  const q = '"[^"]+"|`[^`]+`|[\\w$]+'
  const re = new RegExp(`\\b(?:from|join|update|into)\\s+((?:(?:${q})\\s*\\.\\s*)*(?:${q}))(?:\\s+(?:as\\s+)?([\\w$]+))?`, 'gi')
  const text = clean(statement)
  const find = (obj: Record<string, unknown>, key: string): string | undefined => Object.keys(obj).find((k) => k.toLowerCase() === key.toLowerCase())
  const out: ScopeTable[] = []
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const parts = (m[1]!.match(IDENT) ?? []).map(unquote)
    const table = parts[parts.length - 1]
    if (!table) continue
    const wanted = parts.length > 1 ? parts[parts.length - 2]! : null
    const schemas = wanted ? [find(names, wanted)] : [defaultSchema ? find(names, defaultSchema) : undefined, ...Object.keys(names)]
    for (const sc of schemas) {
      const found = sc ? find(names[sc]!, table) : undefined
      if (sc && found) {
        const alias = m[2] && !NOT_ALIAS.has(m[2].toLowerCase()) ? m[2] : null
        out.push({ schema: sc, table: found, alias, columns: names[sc]![found]! })
        break
      }
    }
  }
  return out
}

/** A query whose rows are rows of one table, so a cell can be changed with an UPDATE on that table: one SELECT, one FROM, no JOIN, grouping, DISTINCT, UNION or subquery. */
export function isSimpleSelect(sql: string): boolean {
  const t = clean(sql).trim().replace(/;\s*$/, '').toLowerCase()
  if (!/^select\b/.test(t) || t.includes(';')) return false
  if ((t.match(/\bfrom\b/g) ?? []).length !== 1) return false
  return !/\b(join|group\s+by|distinct|union|intersect|except|having|window|for\s+update)\b|\bover\s*\(|\(\s*select\b/.test(t)
}

/** One row to change: its primary key (as the result showed it) and the new text of the cells (null: NULL). */
export interface DbRowChange { key: Record<string, string | number | boolean>; set: Record<string, string | null> }

export const quoteIdent = (driver: DbDriver, name: string): string => (driver === 'postgres' ? `"${name.replace(/"/g, '""')}"` : `\`${name.replace(/`/g, '``')}\``)
const literal = (v: string | number | boolean | null): string => (v === null ? 'NULL' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${v.replace(/'/g, "''")}'`)
/** The UPDATE of a change as text, to show before it runs. (What actually runs is parameterized in the main process.) */
export function displayUpdate(driver: DbDriver, schema: string, table: string, c: DbRowChange): string {
  const q = (n: string) => quoteIdent(driver, n)
  return `UPDATE ${q(schema)}.${q(table)} SET ${Object.entries(c.set).map(([k, v]) => `${q(k)} = ${literal(v)}`).join(', ')} WHERE ${Object.entries(c.key).map(([k, v]) => `${q(k)} = ${literal(v)}`).join(' AND ')};`
}

/** A table to peek into: the first rows, quoted the way each server wants. */
export function previewSql(driver: DbDriver, schema: string, table: string): string {
  const q = (n: string) => (driver === 'postgres' ? `"${n.replace(/"/g, '""')}"` : `\`${n.replace(/`/g, '``')}\``)
  return `SELECT * FROM ${q(schema)}.${q(table)} LIMIT 100;`
}

// ---- CREATE TABLE
export interface NewColumn { name: string; type: string; notNull: boolean; pk: boolean; auto: boolean; default: string }
const TYPE_OK = /^[A-Za-z][A-Za-z0-9_ ]{0,39}(\(\s*[0-9]{1,5}(\s*,\s*[0-9]{1,5})?\s*\)|\(\s*('([^']|'')*'\s*,?\s*)+\))?(\[\])?$/
const DEFAULT_OK = /^(-?\d+(\.\d+)?|'([^']|'')*'|NULL|TRUE|FALSE|CURRENT_TIMESTAMP(\(\d{0,1}\))?|now\(\)|gen_random_uuid\(\)|uuid\(\))$/i
const WHOLE = /^(tinyint|smallint|mediumint|int|integer|bigint|int2|int4|int8)$/i
/** What is wrong with the table, or null. The type and the default are checked against a short list of shapes, so a field cannot carry a second statement. */
export function newTableProblem(name: string, cols: NewColumn[]): string | null {
  if (!name.trim()) return 'Give the table a name.'
  if (!cols.length) return 'A table needs at least one column.'
  const seen = new Set<string>()
  for (const c of cols) {
    const n = c.name.trim()
    if (!n) return 'Every column needs a name.'
    if (seen.has(n.toLowerCase())) return `Two columns are called ${n}.`
    seen.add(n.toLowerCase())
    if (!TYPE_OK.test(c.type.trim())) return `The type of ${n} is not one that can be written here (${c.type.trim() || 'empty'}).`
    if (c.auto && !WHOLE.test(c.type.trim().replace(/\(.*$/, ''))) return `${n}: only a whole-number column can count up by itself.`
    if (c.default.trim() && !DEFAULT_OK.test(c.default.trim())) return `The default of ${n} must be a number, a 'text', NULL, TRUE/FALSE, or a time or uuid function.`
    if (c.auto && c.default.trim()) return `${n}: a column that counts up by itself has no default.`
  }
  return null
}
/** The CREATE TABLE for a schema, with every name quoted. Call `newTableProblem` first. */
export function createTableSql(driver: DbDriver, schema: string, name: string, cols: NewColumn[]): string {
  const q = (n: string) => quoteIdent(driver, n.trim())
  const pk = cols.filter((c) => c.pk)
  const lines = cols.map((c) => {
    const parts = [q(c.name), c.type.trim()]
    if (c.auto) parts.push(driver === 'postgres' ? 'GENERATED BY DEFAULT AS IDENTITY' : 'AUTO_INCREMENT')
    if (c.notNull || c.pk) parts.push('NOT NULL')
    if (c.default.trim()) parts.push(`DEFAULT ${c.default.trim()}`)
    return '  ' + parts.join(' ')
  })
  if (pk.length) lines.push(`  PRIMARY KEY (${pk.map((c) => q(c.name)).join(', ')})`)
  return `CREATE TABLE ${q(schema)}.${q(name)} (\n${lines.join(',\n')}\n);`
}
