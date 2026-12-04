import { reactive } from 'vue'
import { previewSql, type DbColumn, type DbConnection, type DbResult, type DbSchema } from '@shared/databases'
import { notify, openPage } from './store'

/** One SQL tab: the text, and what the last run of it gave. Nothing here is saved between runs of the app. */
export interface QueryTab {
  id: string; connId: string; title: string; sql: string
  result: DbResult | null; error: string; running: boolean; runId: string | null
}
interface Tree { loading: boolean; error: string; schemas: DbSchema[] | null }

export const dbs = reactive({
  connections: [] as DbConnection[],
  tabs: [] as QueryTab[],
  /** the tab on screen; null is the home of the module */
  current: null as string | null,
  /** what each connection holds, loaded when it is first opened in the list */
  trees: {} as Record<string, Tree>,
  columns: {} as Record<string, DbColumn[] | 'loading'>
})

/** What an IPC failure says, without the "Error invoking remote method" wrapper. */
export const clean = (e: unknown): string => ((e as Error)?.message ?? String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export async function refreshConnections(): Promise<void> {
  try { dbs.connections = await window.echo.databases.list() as DbConnection[] } catch (e) { notify('error', clean(e)) }
  const alive = new Set(dbs.connections.map((c) => c.id))
  for (const t of dbs.tabs.filter((x) => !alive.has(x.connId))) closeQuery(t.id)
}

export const connectionOf = (id: string): DbConnection | undefined => dbs.connections.find((c) => c.id === id)

export async function loadSchemas(connId: string, force = false): Promise<void> {
  const t = dbs.trees[connId]
  if (t && (t.loading || (t.schemas && !force))) return
  dbs.trees[connId] = { loading: true, error: '', schemas: t?.schemas ?? null }
  try { dbs.trees[connId] = { loading: false, error: '', schemas: await window.echo.databases.schemas({ id: connId }) as DbSchema[] } } catch (e) { dbs.trees[connId] = { loading: false, error: clean(e), schemas: null } }
  for (const k of Object.keys(dbs.columns)) if (k.startsWith(`${connId}\u0000`)) delete dbs.columns[k]
}

const colKey = (connId: string, schema: string, table: string) => `${connId}\u0000${schema}\u0000${table}`
export const columnsOf = (connId: string, schema: string, table: string) => dbs.columns[colKey(connId, schema, table)]
export async function loadColumns(connId: string, schema: string, table: string): Promise<void> {
  const k = colKey(connId, schema, table)
  if (dbs.columns[k]) return
  dbs.columns[k] = 'loading'
  try { dbs.columns[k] = await window.echo.databases.columns({ id: connId, schema, table }) as DbColumn[] } catch (e) { delete dbs.columns[k]; notify('error', clean(e)) }
}

/** Opens a SQL tab on a connection (a table's first rows when `table` is given). */
export function openQuery(connId: string, opts: { sql?: string; title?: string; run?: boolean } = {}): QueryTab {
  const n = dbs.tabs.filter((t) => t.connId === connId).length + 1
  const tab: QueryTab = { id: crypto.randomUUID(), connId, title: opts.title ?? `Query ${n}`, sql: opts.sql ?? '', result: null, error: '', running: false, runId: null }
  dbs.tabs.push(tab)
  dbs.current = tab.id
  openPage('databases')
  const live = dbs.tabs.find((t) => t.id === tab.id)!
  if (opts.run && opts.sql) void runQuery(live.id)
  return live
}
export function openTable(connId: string, schema: string, table: string): void {
  const c = connectionOf(connId)
  if (!c) return
  openQuery(connId, { sql: previewSql(c.driver, schema, table), title: table, run: true })
}
export function setSql(id: string, sql: string): void { const t = dbs.tabs.find((x) => x.id === id); if (t) t.sql = sql }
export function showQuery(id: string): void { dbs.current = id; openPage('databases') }
export function closeQuery(id: string): void {
  const i = dbs.tabs.findIndex((t) => t.id === id)
  if (i < 0) return
  const t = dbs.tabs[i]!
  if (t.running && t.runId) void window.echo.databases.cancel({ runId: t.runId }).catch(() => undefined)
  dbs.tabs.splice(i, 1)
  if (dbs.current === id) dbs.current = dbs.tabs[i]?.id ?? dbs.tabs[i - 1]?.id ?? null
}

/** Runs the text of a tab, or `sql` when only a selection should run. */
export async function runQuery(id: string, sql?: string): Promise<void> {
  const t = dbs.tabs.find((x) => x.id === id)
  const text = (sql ?? t?.sql ?? '').trim()
  if (!t || t.running || !text) return
  t.running = true; t.error = ''; t.runId = crypto.randomUUID()
  const runId = t.runId
  try { t.result = await window.echo.databases.query({ id: t.connId, sql: text, runId }) as DbResult } catch (e) { t.result = null; t.error = clean(e) } finally { t.running = false; t.runId = null }
}
export async function cancelQuery(id: string): Promise<void> {
  const t = dbs.tabs.find((x) => x.id === id)
  if (t?.running && t.runId) await window.echo.databases.cancel({ runId: t.runId }).catch(() => undefined)
}

export async function removeConnection(id: string): Promise<void> {
  try { await window.echo.databases.remove({ id }); delete dbs.trees[id]; await refreshConnections() } catch (e) { notify('error', clean(e)) }
}
