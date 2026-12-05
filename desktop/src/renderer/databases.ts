import { reactive, watch } from 'vue'
import { fromRef, fromTable, isSimpleSelect, previewSql, type DbColumn, type DbConnection, type DbHistoryItem, type DbResult, type DbSchema } from '@shared/databases'
import { notify, openDiagram, openPage } from './store'

/** One SQL tab: the text, and what the last run of it gave. Nothing here is saved between runs of the app. */
export interface QueryTab {
  id: string; connId: string; title: string; sql: string
  /** A tab of the table editor (and not of a query): the table it edits. */
  table?: { schema: string; name: string }
  /** The database (MySQL) or schema (PostgreSQL) this tab works in: its queries run there, and the editor suggests its tables without a prefix. */
  schema?: string
  result: DbResult | null; error: string; running: boolean; runId: string | null
  /** the text of the last run (the selection, when only that ran): what Pin and Reload use */
  ranSql: string
}
/** A result kept on screen while you run other queries. Reload runs its query again and replaces what it shows. Not saved between runs of the app. */
export interface Pin { id: string; connId: string; sql: string; title: string; result: DbResult | null; error: string; running: boolean; runId: string | null; at: number }
interface Tree { loading: boolean; error: string; schemas: DbSchema[] | null }

export const dbs = reactive({
  connections: [] as DbConnection[],
  tabs: [] as QueryTab[],
  pins: [] as Pin[],
  /** what the results strip shows: the last run of the tab on screen ('live') or the id of a pin */
  view: 'live' as string,
  /** the tab on screen; null is the home of the module */
  current: null as string | null,
  /** what each connection holds, loaded when it is first opened in the list */
  trees: {} as Record<string, Tree>,
  columns: {} as Record<string, DbColumn[] | 'loading'>,
  /** what the editor suggests, per connection: schema -> table -> column names */
  complete: {} as Record<string, Record<string, Record<string, string[]>>>
})

/** The results strip along the bottom of the window: its height, which you can drag (not saved). */
export const dock = reactive({ height: Math.round(window.innerHeight * 0.4), /** closed with the ×: what it holds (and the pins) stays, and it comes back with the next run */ hidden: false })

/** What an IPC failure says, without the "Error invoking remote method" wrapper. */
export const clean = (e: unknown): string => ((e as Error)?.message ?? String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export async function refreshConnections(): Promise<void> {
  try { dbs.connections = await window.echo.databases.list() as DbConnection[] } catch (e) { notify('error', clean(e)) }
  const alive = new Set(dbs.connections.map((c) => c.id))
  restoreTabs()
  for (const t of dbs.tabs.filter((x) => !alive.has(x.connId))) closeQuery(t.id)
  for (const p of dbs.pins.filter((x) => !alive.has(x.connId))) unpin(p.id)
}

export const connectionOf = (id: string): DbConnection | undefined => dbs.connections.find((c) => c.id === id)

export async function loadSchemas(connId: string, force = false): Promise<void> {
  const t = dbs.trees[connId]
  if (t && (t.loading || (t.schemas && !force))) return
  dbs.trees[connId] = { loading: true, error: '', schemas: t?.schemas ?? null }
  try { dbs.trees[connId] = { loading: false, error: '', schemas: await window.echo.databases.schemas({ id: connId }) as DbSchema[] }; if (force) delete dbs.complete[connId] } catch (e) { dbs.trees[connId] = { loading: false, error: clean(e), schemas: null } }
  for (const k of Object.keys(dbs.columns)) if (k.startsWith(`${connId}\u0000`)) delete dbs.columns[k]
}

/** Loads the names the editor suggests: the tables of the connection and their columns. Nothing happens when they are already there (unless `force`). */
const loadingNames = new Set<string>()
export async function loadCompletion(connId: string, force = false): Promise<void> {
  if ((dbs.complete[connId] && !force) || loadingNames.has(connId)) return
  loadingNames.add(connId)
  try {
    await loadSchemas(connId)
    const schemas = dbs.trees[connId]?.schemas ?? []
    let cols: Record<string, string[]> = {}
    try { cols = await window.echo.databases.allColumns({ id: connId }) as Record<string, string[]> } catch { /* tables are still suggested, without their columns */ }
    const ns: Record<string, Record<string, string[]>> = {}
    for (const s of schemas) { ns[s.name] = {}; for (const t of s.tables) ns[s.name]![t.name] = cols[`${s.name}.${t.name}`] ?? [] }
    dbs.complete[connId] = ns
  } catch { /* no suggestions until the connection works */ } finally { loadingNames.delete(connId) }
}

/** Reads the connection again: its tables in the list, and what the editor suggests. */
export async function reloadConnection(connId: string): Promise<void> {
  await loadSchemas(connId, true)
  await loadCompletion(connId, true)
}

export const colKey = (connId: string, schema: string, table: string) => `${connId}\u0000${schema}\u0000${table}`
export const columnsOf = (connId: string, schema: string, table: string) => dbs.columns[colKey(connId, schema, table)]
export async function loadColumns(connId: string, schema: string, table: string): Promise<void> {
  const k = colKey(connId, schema, table)
  if (dbs.columns[k]) return
  dbs.columns[k] = 'loading'
  try { dbs.columns[k] = await window.echo.databases.columns({ id: connId, schema, table }) as DbColumn[] } catch (e) { delete dbs.columns[k]; notify('error', clean(e)) }
}

/** Opens a SQL tab on a connection (a table's first rows when `table` is given). */
export function openQuery(connId: string, opts: { sql?: string; title?: string; run?: boolean; schema?: string } = {}): QueryTab {
  const n = dbs.tabs.filter((t) => t.connId === connId).length + 1
  const tab: QueryTab = { id: crypto.randomUUID(), connId, title: opts.title ?? (opts.schema ? `${opts.schema} ${n}` : `Query ${n}`), ...(opts.schema ? { schema: opts.schema } : {}), sql: opts.sql ?? '', result: null, error: '', running: false, runId: null, ranSql: '' }
  dbs.tabs.push(tab)
  dbs.current = tab.id
  openPage('databases')
  const live = dbs.tabs.find((t) => t.id === tab.id)!
  if (opts.run && opts.sql) void runQuery(live.id)
  return live
}
/** Creates a schema (PostgreSQL) or a database (MySQL) on the connection, then reads the connection again so it shows in the list. Throws the server's message. */
export async function createSchema(connId: string, name: string): Promise<void> {
  await window.echo.databases.createSchema({ id: connId, name })
  await reloadConnection(connId)
}
/** Runs a CREATE TABLE (already checked and quoted by `createTableSql`) and reads the connection again so the table shows. Throws the server's message. */
export async function createTable(connId: string, sql: string): Promise<void> {
  await window.echo.databases.query({ id: connId, sql, runId: crypto.randomUUID() })
  await reloadConnection(connId)
}
/** Drops tables of one schema, closes the editors that were open on them, and reads the connection again. Throws the server's message (a table that others point at is refused unless `force`). */
export async function dropTables(connId: string, schema: string, tables: string[], force: boolean): Promise<void> {
  await window.echo.databases.dropTables({ id: connId, schema, tables, force })
  for (const t of [...dbs.tabs]) if (t.connId === connId && t.table?.schema === schema && tables.includes(t.table.name)) closeQuery(t.id)
  for (const n of tables) delete dbs.columns[colKey(connId, schema, n)]
  await reloadConnection(connId)
}
/** The editor of one table: its columns, to change them. One tab per table: opening it again shows the same one. */
export function openTableEditor(connId: string, schema: string, table: string): void {
  const have = dbs.tabs.find((t) => t.connId === connId && t.table?.schema === schema && t.table.name === table)
  if (have) { dbs.current = have.id; openPage('databases'); return }
  const tab: QueryTab = { id: crypto.randomUUID(), connId, title: table, table: { schema, name: table }, sql: '', result: null, error: '', running: false, runId: null, ranSql: '' }
  dbs.tabs.push(tab); dbs.current = tab.id; openPage('databases')
}
/** After a table was changed: its columns are read again where they are cached, and the names the editor suggests. */
export async function tableChanged(connId: string, schema: string, table: string): Promise<void> {
  delete dbs.columns[colKey(connId, schema, table)]
  await reloadConnection(connId)
}
/** Reads a schema of the database and makes a data model of it (tables, columns, keys, relations), then opens it in Diagrams. */
export async function exportToModel(connId: string, schema: string, pick: { tables?: string[]; related?: boolean; name?: string } = {}): Promise<void> {
  notify('info', `Reading ${schema}…`, 3000)
  try {
    const r = await window.echo.databases.toModel({ id: connId, schema, ...(pick.tables ? { tables: pick.tables } : {}), ...(pick.related ? { related: true } : {}), ...(pick.name ? { name: pick.name } : {}) }) as { id: string; name: string; tables: number; relations: number; outside: number; added: number }
    openDiagram(r.id)
    notify('info', `${r.name}: ${r.tables} tables, ${r.relations} relations.${r.added ? ` ${r.added} related table${r.added === 1 ? '' : 's'} came along.` : ''}${r.outside ? ` ${r.outside} relation${r.outside === 1 ? '' : 's'} to other schemas left out.` : ''}`)
  } catch (e) { notify('error', clean(e)) }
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
  t.running = true; t.error = ''; t.runId = crypto.randomUUID(); t.ranSql = text; dbs.view = 'live'; dock.hidden = false
  const runId = t.runId
  try { t.result = await window.echo.databases.query({ id: t.connId, sql: text, runId, ...(t.schema ? { schema: t.schema } : {}) }) as DbResult } catch (e) { t.result = null; t.error = clean(e) } finally { t.running = false; t.runId = null }
}
export async function cancelQuery(id: string): Promise<void> {
  const t = dbs.tabs.find((x) => x.id === id)
  if (t?.running && t.runId) await window.echo.databases.cancel({ runId: t.runId }).catch(() => undefined)
}

export async function removeConnection(id: string): Promise<void> {
  try { await window.echo.databases.remove({ id }); delete dbs.trees[id]; await refreshConnections() } catch (e) { notify('error', clean(e)) }
}

// ---- tabs: renamed by you, and kept when the app closes (the text of each, not what it returned) ----
export function renameTab(id: string, title: string): void {
  const t = dbs.tabs.find((x) => x.id === id)
  const name = title.trim().slice(0, 40)
  if (t && name) t.title = name
}
const TABS_KEY = 'echo-term.db-tabs.v1'
let restored = false
function restoreTabs(): void {
  if (restored) return
  restored = true
  try {
    const raw = JSON.parse(localStorage.getItem(TABS_KEY) ?? 'null') as { tabs?: unknown; current?: unknown } | null
    const alive = new Set(dbs.connections.map((c) => c.id))
    for (const t of Array.isArray(raw?.tabs) ? raw!.tabs : []) {
      const x = t as Partial<QueryTab>
      if (typeof x.id === 'string' && typeof x.connId === 'string' && alive.has(x.connId) && !dbs.tabs.some((y) => y.id === x.id) && dbs.tabs.length < 40) {
        dbs.tabs.push({ id: x.id, connId: x.connId, title: typeof x.title === 'string' && x.title ? x.title.slice(0, 40) : 'Query', ...(typeof x.schema === 'string' && x.schema ? { schema: x.schema.slice(0, 200) } : {}), ...(x.table && typeof x.table.schema === 'string' && typeof x.table.name === 'string' ? { table: { schema: x.table.schema.slice(0, 200), name: x.table.name.slice(0, 200) } } : {}), sql: typeof x.sql === 'string' ? x.sql.slice(0, 100_000) : '', result: null, error: '', running: false, runId: null, ranSql: '' })
      }
    }
    if (!dbs.current && typeof raw?.current === 'string' && dbs.tabs.some((t) => t.id === raw.current)) dbs.current = raw.current
  } catch { /* nothing to restore */ }
}
let saveTimer: number | undefined
watch(() => JSON.stringify({ tabs: dbs.tabs.map((t) => ({ id: t.id, connId: t.connId, title: t.title, sql: t.sql, schema: t.schema, table: t.table })), current: dbs.current }), (json) => {
  if (!restored) return // the saved tabs are read first, never overwritten by an empty list at start-up
  clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => { try { localStorage.setItem(TABS_KEY, json) } catch { /* storage unavailable */ } }, 400)
})

// ---- pinned results ----
const snippet = (sql: string) => { const one = sql.replace(/\s+/g, ' ').trim(); return one.length > 28 ? `${one.slice(0, 27)}…` : one }
/** Keeps what the tab on screen returned: it stays when you run something else. */
export function pinResult(tabId: string): void {
  const t = dbs.tabs.find((x) => x.id === tabId)
  if (!t?.result || !t.ranSql || dbs.pins.length >= 12) return
  const pin: Pin = { id: crypto.randomUUID(), connId: t.connId, sql: t.ranSql, title: fromTable(t.ranSql) ?? snippet(t.ranSql), result: t.result, error: '', running: false, runId: null, at: Date.now() }
  dbs.pins.push(pin)
  dbs.view = pin.id; dock.hidden = false
}
export function unpin(id: string): void {
  const i = dbs.pins.findIndex((p) => p.id === id)
  if (i < 0) return
  const p = dbs.pins[i]!
  if (p.running && p.runId) void window.echo.databases.cancel({ runId: p.runId }).catch(() => undefined)
  dbs.pins.splice(i, 1)
  if (dbs.view === id) dbs.view = 'live'
}
/** Runs the pinned query again, on its connection, and replaces what the pin shows. */
export async function reloadPin(id: string): Promise<void> {
  const p = dbs.pins.find((x) => x.id === id)
  if (!p || p.running) return
  p.running = true; p.error = ''; p.runId = crypto.randomUUID(); dock.hidden = false
  const runId = p.runId
  try { p.result = await window.echo.databases.query({ id: p.connId, sql: p.sql, runId }) as DbResult; p.at = Date.now() } catch (e) { p.error = clean(e) } finally { p.running = false; p.runId = null }
}
export async function cancelPin(id: string): Promise<void> {
  const p = dbs.pins.find((x) => x.id === id)
  if (p?.running && p.runId) await window.echo.databases.cancel({ runId: p.runId }).catch(() => undefined)
}

// ---- editing cells of a result ----
/** Whether the rows of a result can be changed, and how: which table, its key, and which columns may be edited. */
export type EditTarget = { ok: true; schema: string; table: string; pk: string[]; pkIdx: number[]; editable: boolean[] } | { ok: false; reason: string }
export async function resolveEdit(connId: string, sql: string, result: DbResult): Promise<EditTarget> {
  const c = connectionOf(connId)
  const no = (reason: string): EditTarget => ({ ok: false, reason })
  if (!c) return no('The connection was deleted.')
  if (c.readOnly) return no('This connection is read-only.')
  if (!sql || !isSimpleSelect(sql)) return no('Only a plain SELECT from one table can be edited (no JOIN, GROUP BY, DISTINCT or subquery).')
  const ref = fromRef(sql)
  const schema = ref?.schema ?? (c.driver === 'postgres' ? 'public' : c.database)
  if (!ref || !schema) return no('Write the database in front of the table (database.table) to edit its rows.')
  let cols: DbColumn[] = []
  try { cols = await window.echo.databases.columns({ id: connId, schema, table: ref.table }) as DbColumn[] } catch (e) { return no(clean(e)) }
  if (!cols.length) return no(`The table ${schema}.${ref.table} was not found.`)
  const pk = cols.filter((x) => x.pk).map((x) => x.name)
  if (!pk.length) return no('This table has no primary key, so a row cannot be told apart from the others.')
  if (new Set(result.columns).size !== result.columns.length) return no('Two columns of the result have the same name.')
  const pkIdx = pk.map((k) => result.columns.indexOf(k))
  if (pkIdx.some((i) => i < 0)) return no(`Add the primary key (${pk.join(', ')}) to the SELECT to edit its rows.`)
  const names = new Set(cols.map((x) => x.name))
  return { ok: true, schema, table: ref.table, pk, pkIdx, editable: result.columns.map((n) => names.has(n) && !pk.includes(n)) }
}
/** Saves the changed cells (`ri:ci` -> new text, null for NULL) with one UPDATE per row, all or nothing. */
export async function saveEdits(connId: string, target: Extract<EditTarget, { ok: true }>, result: DbResult, pending: Record<string, string | null>): Promise<number> {
  const byRow = new Map<number, Record<string, string | null>>()
  for (const [k, v] of Object.entries(pending)) {
    const [ri, ci] = k.split(':').map(Number) as [number, number]
    const set = byRow.get(ri) ?? {}
    set[result.columns[ci]!] = v
    byRow.set(ri, set)
  }
  const changes = [...byRow].map(([ri, set]) => ({
    key: Object.fromEntries(target.pk.map((name, i) => [name, result.rows[ri]![target.pkIdx[i]!] as string | number | boolean])),
    set
  }))
  const r = await window.echo.databases.updateRows({ id: connId, schema: target.schema, table: target.table, changes }) as { rows: number }
  return r.rows
}

// ---- history ----
export async function loadHistory(connId: string): Promise<DbHistoryItem[]> {
  try { return await window.echo.databases.history({ id: connId }) as DbHistoryItem[] } catch (e) { notify('error', clean(e)); return [] }
}
export async function clearHistory(connId: string): Promise<void> {
  try { await window.echo.databases.historyClear({ id: connId }) } catch (e) { notify('error', clean(e)) }
}
