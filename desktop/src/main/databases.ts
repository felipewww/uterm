import { Client as PgClient, types as pgTypes } from 'pg'
import { createConnection as mysqlConnect, type Connection as MyConnection } from 'mysql2/promise'
import { QUERY_SECONDS, rowCap, quoteIdent, type DbColumn, type DbDriver, type DbResult, type DbRowChange, type DbSchema } from '@shared/databases'
import type { RevColumn, RevFk, RevTable } from '@shared/reverse'

/** Everything needed to open one connection. The password comes from the key store, never from the renderer's records. */
export interface DbTarget { driver: DbDriver; host: string; port: number; database: string; user: string; ssl: boolean; readOnly: boolean; password: string }

/** One open connection to a server, whichever it is. */
interface Live { driver: DbDriver; target: DbTarget; pg?: PgClient; my?: MyConnection; pid?: number; thread?: number }

/** A value the window can show: dates as text, big numbers as text, binary as hex, objects as JSON. */
export function plain(v: unknown): unknown {
  if (v === null || v === undefined) return null
  if (typeof v === 'bigint') return v.toString()
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString()
  if (Buffer.isBuffer(v)) return `\\x${v.subarray(0, 64).toString('hex')}${v.length > 64 ? '…' : ''}`
  if (typeof v === 'object') { try { return JSON.stringify(v) } catch { return String(v) } }
  return v
}

/** Dates and times come back as the server wrote them: parsed into a JavaScript Date they would shift with the time zone of this computer. */
const AS_TEXT = new Set([1082, 1083, 1114, 1184, 1266])
const pgParsers = { getTypeParser: ((oid: number, format?: 'text' | 'binary') => (AS_TEXT.has(oid) ? (v: string) => v : pgTypes.getTypeParser(oid, format as 'text'))) as typeof pgTypes.getTypeParser }

/** The UPDATE of one changed row, with its values apart from the text (`$1` for PostgreSQL, `?` for MySQL): nothing typed in a cell is ever part of the SQL. */
export function buildUpdate(driver: DbDriver, schema: string, table: string, c: DbRowChange): { text: string; values: Array<string | number | boolean | null> } {
  const q = (n: string) => quoteIdent(driver, n)
  const values: Array<string | number | boolean | null> = []
  const ph = (v: string | number | boolean | null) => { values.push(v); return driver === 'postgres' ? `$${values.length}` : '?' }
  const set = Object.entries(c.set).map(([k, v]) => `${q(k)} = ${ph(v)}`).join(', ')
  const where = Object.entries(c.key).map(([k, v]) => `${q(k)} = ${ph(v)}`).join(' AND ')
  return { text: `UPDATE ${q(schema)}.${q(table)} SET ${set} WHERE ${where}`, values }
}

const SYSTEM_PG = ['pg_catalog', 'information_schema']
const SYSTEM_MY = ['mysql', 'information_schema', 'performance_schema', 'sys']

/** PRIMARY KEY / UNIQUE rows of information_schema (table, type, constraint, column): marks the columns. A unique key counts only when it is on one column. */
function markKeys(by: Map<string, RevTable>, rows: string[][]): void {
  const size = new Map<string, number>()
  for (const [, , name] of rows) size.set(name!, (size.get(name!) ?? 0) + 1)
  for (const [table, type, name, column] of rows) {
    const c = by.get(table!)?.columns.find((x) => x.name === column)
    if (!c) continue
    if (type === 'PRIMARY KEY') c.pk = true
    else if (size.get(name!) === 1) c.unique = true
  }
}

/** A PostgreSQL default as the catalog prints it keeps a cast on a plain value (`'x'::character varying`): the cast is dropped, the value is what matters. */
function pgDefault(d: string | null): string | null {
  const m = d ? /^(\('(?:[^']|'')*'\)|'(?:[^']|'')*'|\(?-?\d+(?:\.\d+)?\)?)::[A-Za-z_][\w\s]*(?:\(\d+(?:,\s*\d+)?\))?(?:\[\])?$/.exec(d) : null
  return m ? m[1]!.replace(/^\((.*)\)$/, '$1') : d
}

/** A MySQL column default as SQL text: information_schema gives text defaults without quotes, and expression defaults without parentheses. */
function myDefault(def: unknown, extra: string): string | null {
  if (def == null) return null
  const d = String(def).slice(0, 200)
  if (/DEFAULT_GENERATED/i.test(extra)) return /^current_timestamp(\(\d*\))?$/i.test(d) ? d.toUpperCase() : `(${d})`
  return /^-?\d+(\.\d+)?$/.test(d) ? d : `'${d.replace(/'/g, "''")}'`
}

export interface DescribedFk { name: string; pairs: Array<{ col: string; ref: string }>; refSchema: string; refTable: string; onDelete: string; onUpdate: string }

async function openLive(t: DbTarget): Promise<Live> {
  if (t.driver === 'postgres') {
    const c = new PgClient({
      host: t.host, port: t.port, database: t.database || 'postgres', user: t.user, password: t.password,
      ssl: t.ssl ? { rejectUnauthorized: false } : false, connectionTimeoutMillis: 8000, statement_timeout: QUERY_SECONDS * 1000, application_name: 'uTerm', types: pgParsers
    })
    c.on('error', () => { /* a dropped connection is found out on the next query, which then opens a new one */ })
    await c.connect()
    try {
      if (t.readOnly) await c.query('SET default_transaction_read_only = on')
      const pid = Number((await c.query('SELECT pg_backend_pid() AS pid')).rows[0]?.pid)
      return { driver: 'postgres', target: t, pg: c, pid }
    } catch (e) { void c.end().catch(() => undefined); throw e }
  }
  const c = await mysqlConnect({
    host: t.host, port: t.port, user: t.user, password: t.password, ...(t.database ? { database: t.database } : {}),
    ssl: t.ssl ? { rejectUnauthorized: false } : undefined, connectTimeout: 8000, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true
  }).catch((e: { code?: string; message: string }) => {
    if (e.code === 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED') throw new Error('This MySQL server asks for a secure connection to check the password (caching_sha2_password). Turn on SSL for this connection and try again.')
    throw e
  })
  try {
    if (t.readOnly) await c.query('SET SESSION TRANSACTION READ ONLY')
    return { driver: 'mysql', target: t, my: c, thread: c.threadId }
  } catch (e) { void c.end().catch(() => undefined); throw e }
}

const close = async (l: Live): Promise<void> => { try { if (l.pg) await l.pg.end(); else await l.my?.end() } catch { /* already gone */ } }

/**
 * The open connections of the database module (one per saved connection, opened when first needed) and the queries running on them.
 * Light on purpose: a query stops after QUERY_SECONDS, and at most 100 rows come back (1000 with a LIMIT of its own).
 */
export class DbManager {
  private live = new Map<string, Live>()
  private running = new Map<string, { id: string; stop: () => Promise<void> }>()
  /** Runs the user asked to stop: whatever the server answers, the window is told they were cancelled. */
  private cancelled = new Set<string>()

  private async get(id: string, t: DbTarget): Promise<Live> {
    const known = this.live.get(id)
    if (known) return known
    const l = await openLive(t)
    this.live.set(id, l)
    return l
  }
  /** Drops the open connection of a saved one (after an edit, or when it is deleted); the next use opens a new one. */
  async forget(id: string): Promise<void> { const l = this.live.get(id); this.live.delete(id); if (l) await close(l) }
  async closeAll(): Promise<void> { const all = [...this.live.values()]; this.live.clear(); await Promise.all(all.map(close)) }

  /** Opens a connection just to see that it works. */
  async test(t: DbTarget): Promise<{ version: string; ms: number }> {
    const at = Date.now()
    const l = await openLive(t)
    try {
      const version = l.pg ? String((await l.pg.query('SELECT version() AS v')).rows[0]?.v ?? '') : String(((await l.my!.query({ sql: 'SELECT version() AS v', rowsAsArray: true }))[0] as unknown[][])[0]?.[0] ?? '')
      return { version, ms: Date.now() - at }
    } finally { await close(l) }
  }

  /** Runs the query on `sql`; returns what a statement of a kind gives. A dropped connection is reopened once. */
  private async withLive<T>(id: string, t: DbTarget, fn: (l: Live) => Promise<T>): Promise<T> {
    try { return await fn(await this.get(id, t)) } catch (e) {
      const l = this.live.get(id)
      const dead = l && ((l.pg && (l.pg as unknown as { _ending?: boolean; _ended?: boolean })._ended) || (l.my && (l.my as unknown as { _closing?: boolean })._closing) || /terminated|closed|ECONNRESET|EPIPE|Connection lost/i.test((e as Error).message))
      if (!dead) throw e
      this.live.delete(id); await close(l!)
      return fn(await this.get(id, t))
    }
  }

  async schemas(id: string, t: DbTarget): Promise<DbSchema[]> {
    return this.withLive(id, t, async (l) => {
      let rows: Array<[string, string, string]>
      if (l.pg) {
        const r = await l.pg.query({ text: `SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema <> ALL($1) AND table_schema NOT LIKE 'pg\\_toast%' AND table_schema NOT LIKE 'pg\\_temp%' ORDER BY table_schema, table_name`, values: [SYSTEM_PG], rowMode: 'array' })
        rows = r.rows as Array<[string, string, string]>
        const empty = await l.pg.query({ text: `SELECT schema_name FROM information_schema.schemata WHERE schema_name <> ALL($1) AND schema_name NOT LIKE 'pg\\_toast%' AND schema_name NOT LIKE 'pg\\_temp%' ORDER BY schema_name`, values: [SYSTEM_PG], rowMode: 'array' })
        const out = new Map<string, DbSchema>(); for (const [n] of empty.rows as string[][]) out.set(n!, { name: n!, tables: [] })
        for (const [s, n, k] of rows) { (out.get(s) ?? out.set(s, { name: s, tables: [] }).get(s)!).tables.push({ name: n, kind: k === 'VIEW' ? 'view' : 'table' }) }
        return [...out.values()]
      }
      const [r] = await l.my!.query({ sql: `SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema NOT IN (${SYSTEM_MY.map(() => '?').join(',')}) ORDER BY table_schema, table_name`, values: SYSTEM_MY, rowsAsArray: true })
      rows = r as Array<[string, string, string]>
      const out = new Map<string, DbSchema>()
      // a database with no tables yet (one you just made) has no row above: it is listed from the schemata
      const [empty] = await l.my!.query({ sql: `SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN (${SYSTEM_MY.map(() => '?').join(',')}) ORDER BY schema_name`, values: SYSTEM_MY, rowsAsArray: true })
      for (const [n] of empty as string[][]) out.set(n!, { name: n!, tables: [] })
      for (const [s, n, k] of rows) (out.get(s) ?? out.set(s, { name: s, tables: [] }).get(s)!).tables.push({ name: n, kind: String(k).includes('VIEW') ? 'view' : 'table' })
      return [...out.values()]
    })
  }

  /** Every column of every table, in one go, for the editor's completion: `schema.table` -> column names. Capped, so a huge database stays light. */
  async allColumns(id: string, t: DbTarget): Promise<Record<string, string[]>> {
    const CAP = 20_000
    return this.withLive(id, t, async (l) => {
      let rows: Array<[string, string, string]>
      if (l.pg) rows = (await l.pg.query({ text: `SELECT table_schema, table_name, column_name FROM information_schema.columns WHERE table_schema <> ALL($1) AND table_schema NOT LIKE 'pg\\_toast%' AND table_schema NOT LIKE 'pg\\_temp%' ORDER BY table_schema, table_name, ordinal_position LIMIT ${CAP}`, values: [SYSTEM_PG], rowMode: 'array' })).rows as Array<[string, string, string]>
      else rows = (await l.my!.query({ sql: `SELECT table_schema, table_name, column_name FROM information_schema.columns WHERE table_schema NOT IN (${SYSTEM_MY.map(() => '?').join(',')}) ORDER BY table_schema, table_name, ordinal_position LIMIT ${CAP}`, values: SYSTEM_MY, rowsAsArray: true }))[0] as Array<[string, string, string]>
      const out: Record<string, string[]> = {}
      for (const [s, n, c] of rows) (out[`${s}.${n}`] ??= []).push(String(c))
      return out
    })
  }

  /** Everything the data model needs from one schema: its tables (not views) with columns and keys, and the foreign keys inside it. */
  async reverse(id: string, t: DbTarget, schema: string, only?: string): Promise<{ tables: RevTable[]; fks: RevFk[]; outside: number }> {
    return this.withLive(id, t, async (l) => {
      const by = new Map<string, RevTable>()
      const col = (table: string, c: RevColumn) => { (by.get(table) ?? by.set(table, { name: table, columns: [] }).get(table)!).columns.push(c) }
      const short = (d: unknown): string | null => (d == null ? null : String(d).slice(0, 80))
      let fks: RevFk[] = []; let outside = 0
      if (l.pg) {
        const cols = await l.pg.query({ text: `SELECT c.table_name, c.column_name, c.data_type, c.udt_name, c.character_maximum_length, c.numeric_precision, c.numeric_scale, c.is_nullable = 'YES', c.column_default, c.is_identity = 'YES'
          FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
          WHERE c.table_schema = $1 ${only ? 'AND c.table_name = $2' : ''} ORDER BY c.table_name, c.ordinal_position`, values: only ? [schema, only] : [schema], rowMode: 'array' })
        for (const [tn, cn, dt, udt, len, prec, scale, nullable, def, ident] of cols.rows as unknown[][]) {
          let type = String(dt)
          if (type === 'character varying') type = len ? `varchar(${len})` : 'varchar'
          else if (type === 'character') type = `char(${len ?? 1})`
          else if (type === 'timestamp without time zone') type = 'timestamp'
          else if (type === 'timestamp with time zone') type = 'timestamptz'
          else if (type === 'time without time zone') type = 'time'
          else if (type === 'numeric' && prec) type = `numeric(${prec},${scale ?? 0})`
          else if (type === 'ARRAY') type = `${String(udt).replace(/^_/, '')}[]`
          else if (type === 'USER-DEFINED') type = String(udt)
          const serial = typeof def === 'string' && def.startsWith('nextval(')
          col(String(tn), { name: String(cn), type, nullable: !!nullable, pk: false, unique: false, auto: serial || !!ident, default: serial ? null : pgDefault(short(def)) })
        }
        const keys = await l.pg.query({ text: `SELECT tc.table_name, tc.constraint_type, tc.constraint_name, kcu.column_name
          FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name AND kcu.constraint_schema = tc.constraint_schema AND kcu.table_name = tc.table_name
          WHERE tc.table_schema = $1 ${only ? 'AND tc.table_name = $2' : ''} AND tc.constraint_type IN ('PRIMARY KEY', 'UNIQUE')`, values: only ? [schema, only] : [schema], rowMode: 'array' })
        markKeys(by, keys.rows as string[][])
        const fk = await l.pg.query({ text: `SELECT con.conname, cl.relname, a.attname, fcl.relname, fa.attname, fn.nspname
          FROM pg_constraint con JOIN pg_class cl ON cl.oid = con.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
          JOIN pg_class fcl ON fcl.oid = con.confrelid JOIN pg_namespace fn ON fn.oid = fcl.relnamespace
          CROSS JOIN LATERAL unnest(con.conkey, con.confkey) AS k(ck, fk)
          JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.ck JOIN pg_attribute fa ON fa.attrelid = con.confrelid AND fa.attnum = k.fk
          WHERE con.contype = 'f' AND n.nspname = $1`, values: [schema], rowMode: 'array' })
        for (const [constraint, table, column, refTable, refColumn, refSchema] of fk.rows as string[][]) {
          if (refSchema === schema) fks.push({ constraint: constraint!, table: table!, column: column!, refTable: refTable!, refColumn: refColumn! }); else outside++
        }
      } else {
        const [cols] = await l.my!.query({ sql: `SELECT c.table_name, c.column_name, c.column_type, c.is_nullable = 'YES', c.column_key, c.column_default, c.extra
          FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
          WHERE c.table_schema = ? ${only ? 'AND c.table_name = ?' : ''} ORDER BY c.table_name, c.ordinal_position`, values: only ? [schema, only] : [schema], rowsAsArray: true })
        for (const [tn, cn, ct, nullable, key, def, extra] of cols as unknown[][]) {
          const raw = String(ct); const unsigned = /\bunsigned\b/i.test(raw)
          col(String(tn), { name: String(cn), type: raw.replace(/\s*unsigned\b/i, '').replace(/\s*zerofill\b/i, '').trim(), nullable: !!Number(nullable), pk: key === 'PRI', unique: key === 'UNI', auto: /auto_increment/i.test(String(extra)), unsigned, default: myDefault(def, String(extra)) })
        }
        const [fk] = await l.my!.query({ sql: `SELECT constraint_name, table_name, column_name, referenced_table_name, referenced_column_name FROM information_schema.key_column_usage
          WHERE table_schema = ? AND referenced_table_schema = ? AND referenced_table_name IS NOT NULL ORDER BY constraint_name, ordinal_position`, values: [schema, schema], rowsAsArray: true })
        fks = (fk as string[][]).map(([constraint, table, column, refTable, refColumn]) => ({ constraint: constraint!, table: table!, column: column!, refTable: refTable!, refColumn: refColumn! }))
        const [other] = await l.my!.query({ sql: 'SELECT COUNT(*) FROM information_schema.key_column_usage WHERE table_schema = ? AND referenced_table_schema IS NOT NULL AND referenced_table_schema <> table_schema', values: [schema], rowsAsArray: true })
        outside = Number((other as unknown[][])[0]?.[0] ?? 0)
      }
      return { tables: [...by.values()], fks, outside }
    })
  }

  /** One table as the table editor needs it: its columns with keys and defaults, and the name of its primary key (PostgreSQL needs it to drop it). */
  async describe(id: string, t: DbTarget, schema: string, table: string): Promise<{ columns: RevColumn[]; pkName: string | null; fks: DescribedFk[] }> {
    const r = await this.reverse(id, t, schema, table)
    const found = r.tables.find((x) => x.name === table)
    if (!found) throw new Error(`The table ${schema}.${table} was not found.`)
    let pkName: string | null = null
    if (t.driver === 'postgres') {
      pkName = await this.withLive(id, t, async (l) => {
        const res = await l.pg!.query({ text: `SELECT con.conname FROM pg_constraint con JOIN pg_class cl ON cl.oid = con.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace WHERE con.contype = 'p' AND n.nspname = $1 AND cl.relname = $2`, values: [schema, table], rowMode: 'array' })
        return (res.rows[0]?.[0] as string | undefined) ?? null
      })
    }
    const fks = await this.foreignKeys(id, t, schema, table)
    return { columns: found.columns, pkName, fks }
  }

  /** The foreign keys of one table, a composite one as one entry with its pairs in order. */
  private async foreignKeys(id: string, t: DbTarget, schema: string, table: string): Promise<DescribedFk[]> {
    const act: Record<string, string> = { a: 'NO ACTION', r: 'RESTRICT', c: 'CASCADE', n: 'SET NULL', d: 'SET DEFAULT' }
    return this.withLive(id, t, async (l) => {
      let rows: string[][]
      if (l.pg) {
        const r = await l.pg.query({ text: `SELECT con.conname, a.attname, fa.attname, fn.nspname, fcl.relname, con.confdeltype::text, con.confupdtype::text
          FROM pg_constraint con JOIN pg_class cl ON cl.oid = con.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
          JOIN pg_class fcl ON fcl.oid = con.confrelid JOIN pg_namespace fn ON fn.oid = fcl.relnamespace
          CROSS JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(ck, fk, ord)
          JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.ck JOIN pg_attribute fa ON fa.attrelid = con.confrelid AND fa.attnum = k.fk
          WHERE con.contype = 'f' AND n.nspname = $1 AND cl.relname = $2 ORDER BY con.conname, k.ord`, values: [schema, table], rowMode: 'array' })
        rows = (r.rows as string[][]).map(([n, c, rc, rs, rt, d, u]) => [n!, c!, rc!, rs!, rt!, act[d!] ?? 'NO ACTION', act[u!] ?? 'NO ACTION'])
      } else {
        const [r] = await l.my!.query({ sql: `SELECT k.constraint_name, k.column_name, k.referenced_column_name, k.referenced_table_schema, k.referenced_table_name, r.delete_rule, r.update_rule
          FROM information_schema.key_column_usage k JOIN information_schema.referential_constraints r ON r.constraint_schema = k.constraint_schema AND r.constraint_name = k.constraint_name AND r.table_name = k.table_name
          WHERE k.table_schema = ? AND k.table_name = ? AND k.referenced_table_name IS NOT NULL ORDER BY k.constraint_name, k.ordinal_position`, values: [schema, table], rowsAsArray: true })
        rows = r as string[][]
      }
      const out = new Map<string, DescribedFk>()
      for (const [name, col, ref, rs, rt, del, upd] of rows) {
        const f = out.get(name!) ?? out.set(name!, { name: name!, pairs: [], refSchema: rs!, refTable: rt!, onDelete: del!, onUpdate: upd! }).get(name!)!
        f.pairs.push({ col: col!, ref: ref! })
      }
      return [...out.values()]
    })
  }

  /** Drops tables of one schema. PostgreSQL does it in one statement (all or none); `force` adds CASCADE there (what depends on them goes too) and, on MySQL, switches foreign key checks off for the drop only. Names are quoted. */
  async dropTables(id: string, t: DbTarget, schema: string, tables: string[], force: boolean): Promise<void> {
    if (t.readOnly) throw new Error('This connection is read-only: it refuses anything that writes.')
    if (!tables.length) return
    await this.withLive(id, t, async (l) => {
      const list = tables.map((n) => `${quoteIdent(t.driver, schema)}.${quoteIdent(t.driver, n)}`).join(', ')
      if (l.pg) { await l.pg.query(`DROP TABLE ${list}${force ? ' CASCADE' : ''}`); return }
      if (force) await l.my!.query({ sql: 'SET FOREIGN_KEY_CHECKS = 0' })
      try { await l.my!.query({ sql: `DROP TABLE ${list}` }) } finally { if (force) await l.my!.query({ sql: 'SET FOREIGN_KEY_CHECKS = 1' }).catch(() => undefined) }
    })
  }

  /** Runs the statements of a table edit: all or nothing on PostgreSQL (one transaction); on MySQL one after the other (it cannot undo a CREATE or ALTER), stopping at the first that fails and saying how far it got. */
  async applyDdl(id: string, t: DbTarget, statements: string[]): Promise<void> {
    if (t.readOnly) throw new Error('This connection is read-only: it refuses anything that writes.')
    await this.withLive(id, t, async (l) => {
      if (l.pg) {
        await l.pg.query('BEGIN')
        try { for (const s of statements) await l.pg.query(s); await l.pg.query('COMMIT') } catch (e) { await l.pg.query('ROLLBACK').catch(() => undefined); throw e }
        return
      }
      let done = 0
      for (const s of statements) {
        try { await l.my!.query({ sql: s }); done++ } catch (e) { throw new Error(`${(e as Error).message}${done ? ` (${done} of ${statements.length} statements were applied before this one; MySQL cannot undo them)` : ''}`) }
      }
    })
  }

  async columns(id: string, t: DbTarget, schema: string, table: string): Promise<DbColumn[]> {
    return this.withLive(id, t, async (l) => {
      if (l.pg) {
        const r = await l.pg.query({
          text: `SELECT c.column_name, c.data_type, c.is_nullable = 'YES', EXISTS (SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage k ON k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = c.table_schema AND tc.table_name = c.table_name AND k.column_name = c.column_name)
                 FROM information_schema.columns c WHERE c.table_schema = $1 AND c.table_name = $2 ORDER BY c.ordinal_position`, values: [schema, table], rowMode: 'array'
        })
        return (r.rows as Array<[string, string, boolean, boolean]>).map(([name, type, nullable, pk]) => ({ name, type, nullable, pk }))
      }
      const [r] = await l.my!.query({ sql: 'SELECT column_name, column_type, is_nullable = \'YES\', column_key = \'PRI\' FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position', values: [schema, table], rowsAsArray: true })
      return (r as Array<[string, string, number, number]>).map(([name, type, nullable, pk]) => ({ name, type: String(type), nullable: !!Number(nullable), pk: !!Number(pk) }))
    })
  }

  /**
   * Changes cells of one table: one UPDATE per row, all in one transaction. The table's own primary key decides which row (checked here, not trusted
   * from the window), and every UPDATE must touch exactly one row, otherwise nothing is kept.
   */
  /** Creates a schema (PostgreSQL) or a database (MySQL: the same thing) on the connection. The name is quoted, never pasted in. */
  async createSchema(id: string, t: DbTarget, name: string): Promise<void> {
    if (t.readOnly) throw new Error('This connection is read-only: it refuses anything that writes.')
    await this.withLive(id, t, async (l) => {
      const sql = l.pg ? `CREATE SCHEMA ${quoteIdent('postgres', name)}` : `CREATE DATABASE ${quoteIdent('mysql', name)}`
      if (l.pg) await l.pg.query(sql); else await l.my!.query({ sql })
    })
  }

  async updateRows(id: string, t: DbTarget, schema: string, table: string, changes: DbRowChange[]): Promise<{ rows: number }> {
    const cols = await this.columns(id, t, schema, table)
    if (!cols.length) throw new Error(`The table ${schema}.${table} was not found.`)
    const pk = cols.filter((c) => c.pk).map((c) => c.name)
    if (!pk.length) throw new Error('This table has no primary key, so a row cannot be told apart from the others.')
    const names = new Set(cols.map((c) => c.name))
    for (const c of changes) {
      const keys = Object.keys(c.key)
      if (keys.length !== pk.length || !pk.every((k) => keys.includes(k))) throw new Error(`A change must name the whole primary key (${pk.join(', ')}).`)
      const sets = Object.keys(c.set)
      if (!sets.length) throw new Error('A change has nothing to set.')
      for (const k of sets) { if (!names.has(k)) throw new Error(`The table has no column ${k}.`); if (pk.includes(k)) throw new Error(`The primary key (${k}) cannot be changed here.`) }
    }
    return this.withLive(id, t, async (l) => {
      const begin = l.pg ? 'BEGIN' : 'START TRANSACTION'
      const exec = async (text: string, values: unknown[] = []): Promise<number> => (l.pg ? (await l.pg.query(text, values as never[])).rowCount ?? 0 : Number(((await l.my!.query(text, values))[0] as { affectedRows?: number }).affectedRows ?? 0))
      await exec(begin)
      try {
        let done = 0
        for (const c of changes) {
          const u = buildUpdate(l.driver, schema, table, c)
          const n = await exec(u.text, u.values)
          if (n !== 1) throw new Error(`A change would have touched ${n} rows instead of 1, so nothing was saved.`)
          done += n
        }
        await exec('COMMIT')
        return { rows: done }
      } catch (e) { await exec('ROLLBACK').catch(() => undefined); throw e }
    })
  }

  /** Runs a statement. `runId` names this run so it can be cancelled from the window. */
  /** Runs on one connection are lined up: a tab that works in one schema must not see the schema of the tab that ran just before. */
  private lanes = new Map<string, Promise<unknown>>()
  async run(id: string, t: DbTarget, sql: string, runId: string, schema?: string): Promise<DbResult> {
    const prev = this.lanes.get(id) ?? Promise.resolve()
    const mine = prev.catch(() => undefined).then(() => this.runNow(id, t, sql, runId, schema))
    this.lanes.set(id, mine.catch(() => undefined))
    return mine
  }
  /** The schema the tab works in (`USE` / `search_path`), or back to the connection's own when it has none. */
  private async setSchema(l: Live, schema: string | undefined): Promise<void> {
    if (l.pg) {
      if (schema) await l.pg.query(`SET search_path TO "${schema.replace(/"/g, '""')}", public`)
      else await l.pg.query('RESET search_path')
    } else {
      const db = schema ?? l.target.database
      if (db) await l.my!.query({ sql: `USE \`${db.replace(/`/g, '``')}\`` })
    }
  }
  private async runNow(id: string, t: DbTarget, sql: string, runId: string, schema?: string): Promise<DbResult> {
    const at = Date.now()
    return this.withLive(id, t, async (l) => {
      this.running.set(runId, { id, stop: () => this.stop(l) })
      try {
        await this.setSchema(l, schema)
        const out = await this.exec(l, sql, at)
        if (this.cancelled.has(runId)) throw new Error('Query cancelled')
        return out
      } catch (e) {
        if (this.cancelled.has(runId)) throw new Error('Query cancelled')
        throw e
      } finally { this.running.delete(runId); this.cancelled.delete(runId) }
    })
  }

  private async exec(l: Live, sql: string, at: number): Promise<DbResult> {
    if (l.pg) {
      const res = await l.pg.query({ text: sql, rowMode: 'array' })
      const r = Array.isArray(res) ? res[res.length - 1]! : res // several statements: the last one's result
      const columns = (r.fields ?? []).map((f: { name: string }) => f.name)
      const isRows = columns.length > 0
      const cap = rowCap(sql)
      return { columns, cap, rows: isRows ? (r.rows as unknown[][]).slice(0, cap).map((row) => row.map(plain)) : [], truncated: isRows && r.rows.length > cap, ms: Date.now() - at, affected: isRows ? null : r.rowCount, command: r.command ?? '' }
    }
    const [out, fields] = await l.my!.query({ sql, rowsAsArray: true, timeout: QUERY_SECONDS * 1000 })
    if (Array.isArray(out)) {
      const rows = out as unknown[][]
      const columns = ((fields ?? []) as Array<{ name: string }>).map((f) => f.name)
      const cap = rowCap(sql)
      return { columns, cap, rows: rows.slice(0, cap).map((row) => (Array.isArray(row) ? row.map(plain) : [plain(row)])), truncated: rows.length > cap, ms: Date.now() - at, affected: null, command: 'SELECT' }
    }
    const h = out as { affectedRows?: number }
    return { columns: [], rows: [], truncated: false, ms: Date.now() - at, affected: Number(h.affectedRows ?? 0), command: 'OK' }
  }

  /** Asks the server to stop what a run is doing, from a second connection. */
  async cancel(runId: string): Promise<void> {
    const r = this.running.get(runId)
    if (!r) return
    this.cancelled.add(runId)
    await r.stop()
  }
  private async stop(l: Live): Promise<void> {
    const side = await openLive({ ...l.target, readOnly: false })
    try {
      if (l.pg && l.pid) await side.pg!.query('SELECT pg_cancel_backend($1)', [l.pid])
      else if (l.my && l.thread) await side.my!.query(`KILL QUERY ${Math.trunc(Number(l.thread))}`)
    } finally { await close(side) }
  }
}
