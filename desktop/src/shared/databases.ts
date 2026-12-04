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

/** Queries are light for now: this many rows at most, and none run for longer than the time limit. */
export const MAX_ROWS = 1000
export const QUERY_SECONDS = 30
export interface DbResult {
  columns: string[]
  rows: unknown[][]
  /** The query had more rows than MAX_ROWS: the rest were left out. */
  truncated: boolean
  ms: number
  /** For a statement that writes: how many rows it changed. */
  affected: number | null
  command: string
}

/** True for a DELETE or UPDATE that has no WHERE: the one mistake worth asking about before it runs. */
export function isRiskyWrite(sql: string): boolean {
  const text = sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, "''")
  return text.split(';').some((part) => {
    const p = part.trim().toLowerCase()
    return /^(delete\s+from|update)\s/.test(p) && !/\swhere\s/.test(p)
  })
}

/** A table to peek into: the first rows, quoted the way each server wants. */
export function previewSql(driver: DbDriver, schema: string, table: string): string {
  const q = (n: string) => (driver === 'postgres' ? `"${n.replace(/"/g, '""')}"` : `\`${n.replace(/`/g, '``')}\``)
  return `SELECT * FROM ${q(schema)}.${q(table)} LIMIT 100;`
}
