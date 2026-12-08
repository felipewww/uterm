<script setup lang="ts">
import { useBoxSelect } from '../composables/useBoxSelect'
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch, type Ref } from 'vue'
import SyncBadge from './SyncBadge.vue'
import { ConnectionMode, SelectionMode, MarkerType, VueFlow, useVueFlow, type Edge, type Node } from '@vue-flow/core'
import { Background } from '@vue-flow/background'
import { Controls } from '@vue-flow/controls'
import { REF_ACTIONS, endsOf, normalizeRelation, relationKind, type RefAction, type DiagramMeta, type ErColumn, type ErDoc, type ErKind, type ErRelation, type ErTable } from '@shared/diagrams'
import { TYPE_GROUPS, formatType, keyMismatch, parseType, typeDef } from '@shared/columnTypes'
import ErEdgeView from './ErEdgeView.vue'
import ErSeedDialog from './ErSeedDialog.vue'
import ErTableNode from './ErTableNode.vue'

/**
 * The data-model editor: tables with columns, and the relationships between them (1:1, 1:N, N:1, N:M).
 * It saves plain structure (no colours, no looks) so the model can be exported to something else later.
 */
const props = defineProps<{ id: string; all: DiagramMeta[] }>()
const FLOW = `er-${props.id}`
const { screenToFlowCoordinate, fitView, addNodes, removeNodes, removeEdges, updateNodeInternals } = useVueFlow(FLOW)
useBoxSelect(FLOW)
type Box = Node & { selected?: boolean }
type Arrow = Edge & { selected?: boolean }
const nodes = ref([]) as Ref<Box[]>
const edges = ref([]) as Ref<Arrow[]>
const ready = ref(false)
const failed = ref('')
const status = ref<'saved' | 'saving' | 'error'>('saved')
const failure = ref('')
const wrap = ref<HTMLElement | null>(null)

let counter = 0
const uid = (p: string) => `${p}${Date.now().toString(36)}${(counter++).toString(36)}`

// ---- structure <-> what Vue Flow draws
interface TableData { name: string; columns: ErColumn[]; note?: string; w?: number; domain?: boolean; seed?: Array<Record<string, string>> }
const DEFAULT_W = 290
interface RelData { fromCol: string | null; toCol: string | null; fromEnd: 'one' | 'many'; toEnd: 'one' | 'many'; onDelete?: RefAction; onUpdate?: RefAction }
const toNode = (t: ErTable): Box => ({ id: t.id, type: 'table', position: { x: t.x, y: t.y }, style: { width: `${t.w ?? DEFAULT_W}px` }, data: { name: t.name, columns: t.columns, ...(t.note ? { note: t.note } : {}), ...(t.w ? { w: t.w } : {}), ...(t.domain ? { domain: true } : {}), ...(t.seed?.length ? { seed: t.seed } : {}) } satisfies TableData })
const toEdge = (r: ErRelation): Arrow => ({
  id: r.id, source: r.from.table, target: r.to.table, type: 'er', markerEnd: undefined,
  data: { fromCol: r.from.column ?? null, toCol: r.to.column ?? null, fromEnd: r.fromEnd, toEnd: r.toEnd, onDelete: r.onDelete, onUpdate: r.onUpdate } satisfies RelData
})
function toDoc(): ErDoc {
  return {
    tables: nodes.value.map((n) => {
      const d = n.data as TableData
      return { id: n.id, name: d.name, x: Math.round(n.position.x), y: Math.round(n.position.y), ...(d.w ? { w: d.w } : {}), columns: d.columns, ...(d.domain ? { domain: true } : {}), ...(d.domain && d.seed?.length ? { seed: d.seed } : {}), ...(d.note ? { note: d.note } : {}) }
    }),
    relations: edges.value.map((e) => {
      const d = e.data as RelData
      return {
        id: e.id, from: { table: e.source, column: d.fromCol }, to: { table: e.target, column: d.toCol }, fromEnd: d.fromEnd, toEnd: d.toEnd,
        ...(d.onDelete ? { onDelete: d.onDelete } : {}), ...(d.onUpdate ? { onUpdate: d.onUpdate } : {})
      }
    })
  }
}
/** A line leaves a column on the side that faces the other table. */
function fixSides(): void {
  const x = new Map(nodes.value.map((n) => [n.id, n.position.x]))
  for (const e of edges.value) {
    const d = e.data as RelData
    const right = (x.get(e.source) ?? 0) <= (x.get(e.target) ?? 0)
    e.sourceHandle = d.fromCol ? `c:${d.fromCol}:${right ? 'r' : 'l'}` : 'bottom'
    e.targetHandle = d.toCol ? `c:${d.toCol}:${right ? 'l' : 'r'}` : 'top'
  }
}
function apply(doc: ErDoc): void {
  nodes.value = doc.tables.map(toNode)
  // a line always joins two columns: one drawn to a whole table (older models) goes to its key, or its first column
  const first = (tid: string) => { const cs = doc.tables.find((t) => t.id === tid)?.columns ?? []; return (cs.find((c) => c.pk) ?? cs[0])?.id ?? null }
  edges.value = doc.relations.map(normalizeRelation).map((r) => ({ ...r, from: { ...r.from, column: r.from.column ?? first(r.from.table) }, to: { ...r.to, column: r.to.column ?? first(r.to.table) } }))
    .filter((r) => r.from.column && r.to.column).map(toEdge)
  fixSides()
}

// ---- history and saving (the same way as the flow: one serialised copy per settled change)
let history: string[] = []
let at = -1
let saved = ''
let timer: number | undefined
async function persist(json: string): Promise<void> {
  if (json === saved) return
  status.value = 'saving'
  try { await window.echo.diagrams.save({ id: props.id, doc: JSON.parse(json) }); saved = json; status.value = 'saved' } catch (e) {
    status.value = 'error'; failure.value = (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').slice(0, 300)
  }
}
function settle(): void {
  if (!ready.value) return
  const json = JSON.stringify(toDoc())
  if (json !== history[at]) { history = history.slice(0, at + 1); history.push(json); at++; if (history.length > 200) { history.shift(); at-- } }
  void persist(json)
}
watch([nodes, edges], () => { clearTimeout(timer); timer = window.setTimeout(settle, 450) }, { deep: true })
function step(dir: -1 | 1): void {
  clearTimeout(timer); settle()
  const to = at + dir
  if (to < 0 || to >= history.length) return
  at = to; apply(JSON.parse(history[at]!) as ErDoc); void persist(history[at]!)
  void nextTick(() => updateNodeInternals(nodes.value.map((n) => n.id)))
}
onMounted(async () => {
  try {
    const r = await window.echo.diagrams.get({ id: props.id }) as { doc: ErDoc } | null
    if (!r) { failed.value = 'This data model no longer exists.'; return }
    apply({ tables: r.doc.tables ?? [], relations: r.doc.relations ?? [] })
    saved = history[0] = JSON.stringify(toDoc()); at = 0
    ready.value = true
    await nextTick(); setTimeout(() => void fitView({ padding: 0.25, maxZoom: 1 }), 60)
  } catch (e) { failed.value = (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }
})
onBeforeUnmount(() => { clearTimeout(timer); clearTimeout(noticeTimer); clearTimeout(sureTimer); if (ready.value) void persist(JSON.stringify(toDoc())) })
// ---- the cloud brought a newer version of this diagram (another computer saved it)
async function reloadFromStore(force: boolean): Promise<void> {
  if (!ready.value) return
  // edits of my own that the cloud has not seen: never replaced silently, they become a conflict the person resolves
  if (!force && JSON.stringify(toDoc()) !== saved) { void window.echo.sync.reportLocalEdit({ id: props.id, doc: toDoc() as unknown as Record<string, unknown> }).catch(() => undefined); return }
  clearTimeout(timer)
  const r = await window.echo.diagrams.get({ id: props.id }) as { doc: ErDoc } | null
  if (!r) return
  apply({ tables: r.doc.tables ?? [], relations: r.doc.relations ?? [] })
  saved = JSON.stringify(toDoc()); history = [saved]; at = 0
  await nextTick(); updateNodeInternals(nodes.value.map((n) => n.id))
}
const offApplied = window.echo.events.onSyncApplied((p) => { if (p.id === props.id) void reloadFromStore(p.force) })
onBeforeUnmount(offApplied)


// ---- tables
function addTable(): void {
  const r = wrap.value?.getBoundingClientRect()
  const c = r ? screenToFlowCoordinate({ x: r.left + r.width / 2 + (counter % 5) * 28, y: r.top + r.height / 2 + (counter % 5) * 28 }) : { x: 0, y: 0 }
  const names = new Set(nodes.value.map((n) => (n.data as TableData).name))
  let i = nodes.value.length + 1; while (names.has(`table_${i}`)) i++
  const t: ErTable = { id: uid('t'), name: `table_${i}`, x: Math.round(c.x - DEFAULT_W / 2), y: Math.round(c.y - 60), columns: [{ id: uid('c'), name: 'id', type: 'uuid', pk: true, nn: true }] }
  for (const n of nodes.value) n.selected = false
  const node = toNode(t); node.selected = true
  addNodes([node])
}
const selTable = computed(() => { const s = nodes.value.filter((n) => n.selected); return s.length === 1 ? s[0]! : null })
const selEdge = computed(() => (selTable.value ? null : edges.value.find((e) => e.selected) ?? null))
/** The names of the primary key columns of the selected table, when there is more than one. */
const compositeKey = computed(() => (tableData.value?.columns ?? []).filter((c) => c.pk).map((c) => c.name))
const tableData = computed(() => (selTable.value ? (selTable.value.data as TableData) : null))
function setTable(patch: Partial<TableData>): void { const n = selTable.value; if (n) n.data = { ...n.data, ...patch } }
/** A table was made wider (from either side): its width and, when pulled from the left, its position are kept. */
provide('er-size', (id: string, w: number, x: number) => {
  const n = nodes.value.find((v) => v.id === id)
  if (!n) return
  const width = Math.round(w)
  n.data = { ...n.data, w: width === DEFAULT_W ? undefined : width }
  n.style = { width: `${width}px` }
  n.position = { x: Math.round(x), y: n.position.y }
  fixSides()
  void nextTick(() => updateNodeInternals([id]))
})
provide('er-rename', (id: string, name: string) => { const n = nodes.value.find((x) => x.id === id); if (n) n.data = { ...n.data, name } })

// ---- columns of the selected table
function setColumns(columns: ErColumn[]): void {
  const n = selTable.value; if (!n) return
  // a seed cell of a column that is gone goes with it
  const alive0 = new Set(columns.map((c) => c.id))
  const seed = (n.data as TableData).seed?.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => alive0.has(k))))
  n.data = { ...n.data, columns, ...(seed ? { seed } : {}) }
  // a line that was on a column that is gone goes with it
  const alive = new Set(columns.map((c) => c.id))
  edges.value = edges.value.filter((e) => {
    const d = e.data as RelData
    return !((e.source === n.id && d.fromCol && !alive.has(d.fromCol)) || (e.target === n.id && d.toCol && !alive.has(d.toCol)))
  })
  void nextTick(() => updateNodeInternals([n.id]))
}
function addColumn(): void { setColumns([...(tableData.value?.columns ?? []), { id: uid('c'), name: 'column', type: 'varchar(255)' }]) }
function patchColumn(id: string, patch: Partial<ErColumn>): void { setColumns((tableData.value?.columns ?? []).map((c) => (c.id === id ? { ...c, ...patch } : c))) }
const removeColumn = (id: string) => setColumns((tableData.value?.columns ?? []).filter((c) => c.id !== id))
function moveColumn(id: string, dir: -1 | 1): void {
  const cols = [...(tableData.value?.columns ?? [])]
  const i = cols.findIndex((c) => c.id === id); const j = i + dir
  if (i < 0 || j < 0 || j >= cols.length) return
  ;[cols[i], cols[j]] = [cols[j]!, cols[i]!]
  setColumns(cols)
}
type Flag = 'pk' | 'fk' | 'nn' | 'unique' | 'autoIncrement' | 'unsigned'
const FLAGS: { k: Flag; label: string; title: string }[] = [
  { k: 'pk', label: 'PK', title: 'Primary key' }, { k: 'fk', label: 'FK', title: 'Foreign key: set by a relationship, not by hand' }, { k: 'nn', label: 'NN', title: 'Not null' },
  { k: 'unique', label: 'UQ', title: 'Unique' }, { k: 'autoIncrement', label: 'AI', title: 'Auto increment (whole numbers only)' }, { k: 'unsigned', label: 'UN', title: 'Unsigned: no negative values (numbers only)' }
]
/** The type picker: a base type from the list plus what goes in its parentheses; text that is none of the known types is kept as typed. */
/** The chips shown for a column: FK is not among them, it is not a setting (the relationships decide it). */
const CHIPS = FLAGS.filter((f) => f.k !== 'fk')
const CUSTOM = '__custom'
const partsOf = (c: ErColumn) => parseType(c.type)
const baseOf = (c: ErColumn) => { const p = partsOf(c); return p.known ? p.base : CUSTOM }
function setBase(c: ErColumn, base: string): void {
  if (base === CUSTOM) { patchColumn(c.id, { type: partsOf(c).known ? '' : c.type }); return }
  const d = typeDef(base)
  const keep = partsOf(c).known && partsOf(c).base === base ? partsOf(c).params : ''
  const patch: Partial<ErColumn> = { type: formatType(base, keep || d?.start || '') }
  if (!d?.integer) patch.autoIncrement = false
  if (!d?.numeric) patch.unsigned = false
  patchColumn(c.id, patch)
}
const flagAllowed = (c: ErColumn, k: Flag): boolean => {
  const d = typeDef(partsOf(c).base)
  return k === 'autoIncrement' ? !!d?.integer : k === 'unsigned' ? !!d?.numeric : true
}
function toggle(c: ErColumn, k: Flag): void {
  if (locked(c, k)) return // FK follows the relationships, and a primary key is always not null (and unique when alone)
  patchColumn(c.id, { [k]: !c[k], ...(k === 'pk' && !c.pk ? { nn: true } : {}) })
  if (k === 'unique') followUnique(c.id, !c.unique)
}
/** The rule seen from the column: a unique foreign key makes its line 1:1, and one that stops being unique makes it 1:N. */
function followUnique(colId: string, unique: boolean): void {
  const t = selTable.value
  if (!t) return
  for (const e of edges.value) {
    const r = fkRef(e)
    if (!r || r.table !== t.id || r.col !== colId) continue
    const kind = relationKind(e.data as RelData)
    if (unique && kind === '1:N') changeRel(e, endsOf('1:1'))
    else if (!unique && kind === '1:1') changeRel(e, endsOf('1:N'))
  }
}

// ---- relationships
/** The side of a relationship that holds the foreign key: the "many" side (for 1:1, the side it was dragged to). N:M has none: it needs a table in between. */
type Side = 'from' | 'to'
const fkSideOf = (d: RelData): Side | null => (d.fromEnd === 'many' && d.toEnd === 'many' ? null : d.toEnd === 'many' ? 'to' : d.fromEnd === 'many' ? 'from' : 'to')
const fkRef = (e: Arrow): { table: string; col: string; refTable: string; refCol: string | null } | null => {
  const d = e.data as RelData; const side = fkSideOf(d)
  if (!side) return null
  const col = side === 'to' ? d.toCol : d.fromCol
  if (!col) return null
  return side === 'to' ? { table: e.target, col, refTable: e.source, refCol: d.fromCol } : { table: e.source, col, refTable: e.target, refCol: d.toCol }
}
const columnOf = (table: string, col: string | null): ErColumn | undefined => (nodes.value.find((n) => n.id === table)?.data as TableData | undefined)?.columns.find((k) => k.id === col)
/** What is wrong with the types of a foreign key and the key it points at (null when fine, or when there is no foreign key, as in N:M). */
function mismatchOf(source: string, target: string, d: RelData): string | null {
  const side = fkSideOf(d)
  if (!side) return null
  const fk = columnOf(side === 'to' ? target : source, side === 'to' ? d.toCol : d.fromCol)
  const ref = columnOf(side === 'to' ? source : target, side === 'to' ? d.fromCol : d.toCol)
  return fk && ref ? keyMismatch(fk, ref) : null
}
const notice = ref('')
let noticeTimer: number | undefined
function refuse(text: string): void { notice.value = text; clearTimeout(noticeTimer); noticeTimer = window.setTimeout(() => { notice.value = '' }, 7000) }
/** A column is a foreign key exactly when a relationship uses it as one: the flag follows the lines, it is never set by hand. */
function reconcileFks(): void {
  const keys = new Set<string>()
  for (const e of edges.value) { const r = fkRef(e); if (r) keys.add(`${r.table}:${r.col}`) }
  for (const n of nodes.value) {
    const cols = (n.data as TableData).columns
    if (cols.every((c) => !!c.fk === keys.has(`${n.id}:${c.id}`))) continue
    n.data = { ...n.data, columns: cols.map((c) => ({ ...c, fk: keys.has(`${n.id}:${c.id}`) })) }
  }
}
watch(edges, reconcileFks, { deep: true, flush: 'sync' })
/** A primary key cannot be null. Alone it is also unique; with others (a composite key) only the set of them is, so no column of it is marked unique. */
function reconcileKeys(): void {
  for (const n of nodes.value) {
    const cols = (n.data as TableData).columns
    const pks = cols.filter((c) => c.pk).length
    if (cols.every((c) => !c.pk || (c.nn && !!c.unique === (pks === 1)))) continue
    n.data = { ...n.data, columns: cols.map((c) => (c.pk ? { ...c, nn: true, unique: pks === 1 } : c)) }
  }
}
watch(nodes, reconcileKeys, { deep: true, flush: 'sync' })
const locked = (c: ErColumn, k: Flag): boolean => k === 'fk' || (!!c.pk && (k === 'nn' || k === 'unique'))
/** In a 1:1 the foreign key must be unique, or the line would really be a 1:N: it is marked when the line becomes 1:1 and unmarked when it stops being one. */
function setUnique(table: string, col: string, on: boolean): void {
  const n = nodes.value.find((x) => x.id === table)
  const k = (n?.data as TableData | undefined)?.columns.find((c) => c.id === col)
  if (!n || !k || k.pk || !!k.unique === on) return
  n.data = { ...n.data, columns: (n.data as TableData).columns.map((c) => (c.id === col ? { ...c, unique: on } : c)) }
}
/** Runs a change to a relationship and keeps the FK flags in step: the column that held the key before loses the flag (unless another line needs it), the new one gets it. */
function changeRel(e: Arrow, patch: Partial<RelData>, ends?: { source: string; target: string }): void {
  const bad = mismatchOf(ends?.source ?? e.source, ends?.target ?? e.target, { ...(e.data as RelData), ...patch })
  if (bad) { refuse(`Not allowed: ${bad}. Change a column type first.`); return }
  const before = fkRef(e)
  const wasOne = relationKind(e.data as RelData) === '1:1'
  e.data = { ...(e.data as RelData), ...patch }
  if (ends) { e.source = ends.source; e.target = ends.target }
  fixSides()
  const after = fkRef(e)
  const same = !!before && !!after && after.table === before.table && after.col === before.col
  const isOne = relationKind(e.data as RelData) === '1:1'
  if (before && wasOne && (!isOne || !same) && !edges.value.some((x) => x !== e && relationKind(x.data as RelData) === '1:1' && fkRef(x)?.table === before.table && fkRef(x)?.col === before.col)) setUnique(before.table, before.col, false)
  if (isOne && after) setUnique(after.table, after.col, true)
}
function onConnect(c: { source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }): void {
  const col = (h?: string | null) => /^c:([^:]+):/.exec(h ?? '')?.[1] ?? null
  let src = { table: c.source, col: col(c.sourceHandle) }; let dst = { table: c.target, col: col(c.targetHandle) }
  if (!src.col || !dst.col || (src.table === dst.table && src.col === dst.col)) return
  // dragged from the foreign key to the key it points at: turn it around so the key side is the "one"
  const isPk = (t: { table: string; col: string | null }) => !!(nodes.value.find((n) => n.id === t.table)?.data as TableData | undefined)?.columns.find((k) => k.id === t.col)?.pk
  if (src.col && dst.col && !isPk(src) && isPk(dst)) [src, dst] = [dst, src]
  const bad = mismatchOf(src.table, dst.table, { fromCol: src.col, toCol: dst.col, ...endsOf('1:N') })
  if (bad) { refuse(`Not allowed: ${bad}. A foreign key must have the same type as the key it points at.`); return }
  const rel: ErRelation = { id: uid('r'), from: { table: src.table, column: src.col }, to: { table: dst.table, column: dst.col }, ...endsOf('1:N') }
  const e = toEdge(rel)
  edges.value = [...edges.value, e]
  const added = edges.value[edges.value.length - 1]!
  fixSides()
  for (const n of nodes.value) n.selected = false
  for (const x of edges.value) x.selected = x === added
}
// the columns a line joins light up while the pointer is on it, or while it is selected
const hovered = ref<string | null>(null)
// selecting a table lights every line that touches it (the foreign keys it holds and those pointing at it), and the rest fade back
const litEdges = computed(() => {
  const t = selTable.value
  return { active: !!t, ids: new Set(t ? edges.value.filter((e) => e.source === t.id || e.target === t.id).map((e) => e.id) : []) }
})
provide('er-lit', litEdges)
const hot = computed(() => {
  const set = new Set<string>()
  for (const e of edges.value) if (e.id === hovered.value || e.selected || litEdges.value.ids.has(e.id)) { const d = e.data as RelData; if (d.fromCol) set.add(d.fromCol); if (d.toCol) set.add(d.toCol) }
  return set
})
provide('er-hot', hot)
/** Dragging an end of a selected line onto another column moves the relationship there. */
function onEdgeUpdate({ edge, connection }: { edge: Edge; connection: { source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null } }): void {
  const col = (h?: string | null) => /^c:([^:]+):/.exec(h ?? '')?.[1]
  const fromCol = col(connection.sourceHandle); const toCol = col(connection.targetHandle)
  const e = edges.value.find((x) => x.id === edge.id)
  if (!e || !fromCol || !toCol || (connection.source === connection.target && fromCol === toCol)) return
  changeRel(e, { fromCol, toCol }, { source: connection.source, target: connection.target })
}
const edgeBad = (e: Arrow): string | null => mismatchOf(e.source, e.target, e.data as RelData)
/** Set when a column type was changed after the line was drawn and the two no longer match. */
const badColumn = (colId: string): string | null => { const t = selTable.value; if (!t) return null; const e = edges.value.find((x) => { const r = fkRef(x); return r?.table === t.id && r.col === colId }); return e ? edgeBad(e) : null }
const badEdges = computed(() => new Set(edges.value.filter((e) => edgeBad(e)).map((e) => e.id)))
provide('er-bad', badEdges)
const ACTION_LABEL: Record<RefAction, string> = { 'no action': 'No action', restrict: 'Restrict', cascade: 'Cascade', 'set null': 'Set null', 'set default': 'Set default' }
const ACTION_HINT: Record<RefAction, string> = {
  'no action': 'Refuses the change if rows still point at it (checked at the end of the statement).',
  restrict: 'Refuses the change right away if rows still point at it.',
  cascade: 'Applies the same change to the rows that point at it (on delete: deletes them).',
  'set null': 'Empties the foreign key of the rows that point at it.',
  'set default': 'Sets the foreign key of the rows that point at it to its default value.'
}
const actionNow = (k: 'onDelete' | 'onUpdate'): RefAction => (relData.value?.[k] ?? 'no action')
function pickAction(k: 'onDelete' | 'onUpdate', ev: Event): void {
  const v = (ev.target as HTMLSelectElement).value as RefAction
  setRel({ [k]: v === 'no action' ? undefined : v })
}
/** "No action" is rarely the intent: tell the user. */
const noActionWarn = computed<string | null>(() => {
  const d = actionNow('onDelete') === 'no action', u = actionNow('onUpdate') === 'no action'
  if (!d && !u) return null
  return `${d && u ? 'On delete and on update are' : d ? 'On delete is' : 'On update is'} on "No action". It is rarely the intent: choose Restrict or Cascade on purpose.`
})
/** "Set null" can only be chosen when the foreign key column may be null. */
const nullable = (e: Arrow): boolean => {
  const r = fkRef(e)
  const col = r ? columnOf(r.table, r.col) : undefined
  return !col || !(col.nn || col.pk)
}
const setNullOk = computed(() => (selEdge.value ? nullable(selEdge.value) : true))
/** A column that became NOT NULL (or a primary key) can no longer be set to null by a line: that action goes back to "No action". */
function reconcileActions(): void {
  let touched = ''
  for (const e of edges.value) {
    const d = e.data as RelData
    if ((d.onDelete !== 'set null' && d.onUpdate !== 'set null') || nullable(e)) continue
    touched = fkRef(e)?.col ? columnOf(fkRef(e)!.table, fkRef(e)!.col)?.name ?? '' : ''
    e.data = { ...d, ...(d.onDelete === 'set null' ? { onDelete: undefined } : {}), ...(d.onUpdate === 'set null' ? { onUpdate: undefined } : {}) }
  }
  if (touched) refuse(`${touched} is not nullable, so "Set null" went back to "No action".`)
}
watch([nodes, edges], reconcileActions, { deep: true, flush: 'sync' })
/** Which end of a line gets the circle ("zero"): the referenced end, when the foreign key may be null. The key's NOT NULL decides, nothing else. */
const optionalEnd = computed(() => {
  const m = new Map<string, 'from' | 'to'>()
  for (const e of edges.value) {
    const side = fkSideOf(e.data as RelData); const r = fkRef(e)
    const col = r ? columnOf(r.table, r.col) : undefined
    if (side && col && !col.nn && !col.pk) m.set(e.id, side === 'to' ? 'from' : 'to')
  }
  return m
})
provide('er-optional', optionalEnd)
/** The two key rows in reading order: the key being referenced first, then the foreign key that points at it (a many-to-many line has no such order). */
const keyRows = computed(() => {
  const e = selEdge.value
  if (!e) return []
  const from = { key: 'fromCol' as const, table: e.source }; const to = { key: 'toCol' as const, table: e.target }
  if (!refRole.value) return [{ ...from, role: '' }, { ...to, role: '' }]
  const fk = refRole.value === 'to' ? to : from; const ref = refRole.value === 'to' ? from : to
  return [{ ...ref, role: 'referenced key' }, { ...fk, role: 'foreign key' }]
})
const relData = computed(() => (selEdge.value ? (selEdge.value.data as RelData) : null))
const relType = computed<ErKind>(() => (relData.value ? relationKind(relData.value) : '1:N'))
function setRel(patch: Partial<RelData>): void { const e = selEdge.value; if (e) changeRel(e, patch) }
/** The crow's-foot notation of each type, drawn small on its button. */
const GLYPH: Record<ErKind, string> = {
  '1:1': 'M3 6h22M9 2v8M19 2v8',
  '1:N': 'M3 6h22M9 2v8M25 2 19 6l6 4',
  'N:1': 'M3 6h22M3 2l6 4-6 4M19 2v8',
  'N:M': 'M3 6h22M3 2l6 4-6 4M25 2 19 6l6 4'
}
const KINDS: { id: ErKind; hint: string }[] = [
  { id: '1:1', hint: 'One to one: each row on one side matches at most one on the other.' },
  { id: '1:N', hint: 'One to many: a row of the first table can have many rows in the second.' },
  { id: 'N:M', hint: 'Many to many: rows on both sides can have many on the other.' }
]
const setType = (k: ErKind): void => setRel(endsOf(k))
const refRole = computed(() => (selEdge.value && relData.value ? fkSideOf(relData.value) : null))
/** Lines that read "orders.user_id → users.id" for a foreign key column of the selected table. */
const refOfColumn = (colId: string): string => { const t = selTable.value; if (!t) return ''; const e = edges.value.find((x) => { const r = fkRef(x); return r?.table === t.id && r.col === colId }); const r = e ? fkRef(e) : null; return r ? endLabel(r.refTable, r.refCol) : '' }
const nameOf = (tableId: string) => (nodes.value.find((n) => n.id === tableId)?.data as TableData | undefined)?.name ?? '?'
const colName = (tableId: string, colId: string | null) => (colId ? (nodes.value.find((n) => n.id === tableId)?.data as TableData | undefined)?.columns.find((c) => c.id === colId)?.name ?? '' : '')
const endLabel = (tableId: string, colId: string | null) => `${nameOf(tableId)}${colId ? '.' + colName(tableId, colId) : ''}`

/** Deleting a table takes two clicks: the first arms the button, the second (within a few seconds) deletes. */
const seedOpen = ref(false)
watch(() => selTable.value?.id, () => { seedOpen.value = false })
const sureDelete = ref(false)
let sureTimer: number | undefined
function askDelete(): void {
  if (!sureDelete.value) { sureDelete.value = true; clearTimeout(sureTimer); sureTimer = window.setTimeout(() => { sureDelete.value = false }, 4000); return }
  sureDelete.value = false; clearTimeout(sureTimer); removeSelected()
}
watch(() => selTable.value?.id, () => { sureDelete.value = false })
function removeSelected(): void {
  const n = selTable.value; const e = selEdge.value
  if (n) removeNodes([n.id]); else if (e) removeEdges([e.id])
}
function onKey(e: KeyboardEvent): void {
  const typing = (e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]')
  if (!(e.ctrlKey || e.metaKey) || e.altKey || typing || !ready.value) return
  const k = e.key.toLowerCase()
  if (k === 'z') { e.preventDefault(); step(e.shiftKey ? 1 : -1) } else if (k === 'y') { e.preventDefault(); step(1) }
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
const stats = computed(() => `${nodes.value.length} ${nodes.value.length === 1 ? 'table' : 'tables'} · ${edges.value.length} ${edges.value.length === 1 ? 'relationship' : 'relationships'}`)
</script>

<template>
  <div class="dc er" tabindex="-1">
    <div class="dc-body">
      <aside class="er-panel" aria-label="Properties">
        <div class="er-head">
          <button class="dc-btn er-new" title="Add a table" @click="addTable"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9" /></svg>Table</button>
          <div class="dc-undo">
            <button class="dc-btn" title="Undo (Ctrl+Z)" aria-label="Undo" :disabled="at <= 0" @click="step(-1)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M6 4 3 7l3 3M3 7h6a4 4 0 0 1 0 8H7" /></svg></button>
            <button class="dc-btn" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" :disabled="at >= history.length - 1" @click="step(1)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m10 4 3 3-3 3M13 7H7a4 4 0 0 0 0 8h2" /></svg></button>
          </div>
        </div>
        <p class="er-info"><span>{{ stats }}</span><span class="dc-status er-saved" :class="status" role="status" :title="status === 'error' ? failure : undefined">{{ status === 'saving' ? 'Saving…' : status === 'error' ? 'Could not save' : 'Saved' }}</span><SyncBadge :id="id" /></p>
        <div class="er-scroll">
        <template v-if="selTable && tableData">
          <section class="ep-card">
            <div class="ep-lab-row"><label class="ep-lab" for="ep-table-name">Table name</label><button class="ep-ic del" :class="{ sure: sureDelete }" :title="sureDelete ? 'Click again to delete the table' : 'Delete the table'" :aria-label="sureDelete ? 'Click again to delete the table' : 'Delete the table'" @click="askDelete" @blur="sureDelete = false"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 4.75h10M6 4.75V3.25h4v1.5M4.5 4.75l.55 8.25h5.9l.55-8.25M6.75 7v3.75M9.25 7v3.75" /></svg><span v-if="sureDelete">Click again to delete</span></button></div>
            <input id="ep-table-name" :value="tableData.name" class="ep-in ep-title" type="text" maxlength="80" placeholder="table_name" @input="setTable({ name: ($event.target as HTMLInputElement).value })">
          </section>

          <section class="ep-group">
            <div class="ep-opt ep-domain">
              <span>Domain table <small>A lookup table (statuses, types…) whose rows are inserted by a seed</small></span>
              <button class="ep-switch" role="switch" :aria-checked="!!tableData.domain" :class="{ on: tableData.domain }" aria-label="Domain table" @click="setTable({ domain: tableData.domain ? undefined : true })"><i></i></button>
            </div>
            <button v-if="tableData.domain" class="ep-seed" :disabled="!tableData.columns.length" @click="seedOpen = true">
              <span>Seed data</span><em>{{ tableData.seed?.length ?? 0 }} {{ (tableData.seed?.length ?? 0) === 1 ? 'row' : 'rows' }}</em>
              <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m6 4 4 4-4 4" /></svg>
            </button>
          </section>

          <aside v-if="compositeKey.length > 1" class="ep-info" role="note">
            <svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" /><path d="M8 7.25v3.5M8 5.25v.01" /></svg>
            <p><b>Composite primary key</b><span>{{ compositeKey.join(' + ') }}</span>Together they are unique; none of them is unique on its own.</p>
          </aside>

          <section class="ep-sec">
            <header class="ep-sec-head"><h3>Columns</h3><span class="ep-count">{{ tableData.columns.length }}</span></header>
            <p v-if="!tableData.columns.length" class="ep-empty">No columns yet.</p>
            <article v-for="(c, i) in tableData.columns" :key="c.id" class="ep-col" :class="{ pk: c.pk, fk: !c.pk && c.fk, bad: !!badColumn(c.id) }">
              <div class="ep-row">
                <input :value="c.name" class="ep-in ep-name" type="text" maxlength="80" placeholder="column_name" aria-label="Column name" @input="patchColumn(c.id, { name: ($event.target as HTMLInputElement).value })">
                <div class="ep-acts">
                  <button class="ep-ic" title="Move up" aria-label="Move up" :disabled="i === 0" @click="moveColumn(c.id, -1)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 9.5 4-4 4 4" /></svg></button>
                  <button class="ep-ic" title="Move down" aria-label="Move down" :disabled="i === tableData.columns.length - 1" @click="moveColumn(c.id, 1)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6.5 4 4 4-4" /></svg></button>
                  <button class="ep-ic del" title="Remove the column" aria-label="Remove the column" @click="removeColumn(c.id)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 4.75h10M6 4.75V3.25h4v1.5M4.5 4.75l.55 8.25h5.9l.55-8.25M6.75 7v3.75M9.25 7v3.75" /></svg></button>
                </div>
              </div>
              <div class="ep-row">
                <select :value="baseOf(c)" class="ep-in ep-sel ep-base" aria-label="Column type" @change="setBase(c, ($event.target as HTMLSelectElement).value)">
                  <optgroup v-for="g in TYPE_GROUPS" :key="g.label" :label="g.label"><option v-for="t in g.types" :key="t.id" :value="t.id">{{ t.id }}</option></optgroup>
                  <option :value="CUSTOM">other…</option>
                </select>
                <input v-if="baseOf(c) === CUSTOM" :value="c.type" class="ep-in ep-par" type="text" maxlength="60" placeholder="type as written" aria-label="Custom type" @input="patchColumn(c.id, { type: ($event.target as HTMLInputElement).value })">
                <input v-else-if="typeDef(partsOf(c).base)?.params" :value="partsOf(c).params" class="ep-in ep-par" type="text" maxlength="40" :placeholder="typeDef(partsOf(c).base)?.params === 'precision' ? '10,2' : typeDef(partsOf(c).base)?.params === 'values' ? `'a','b'` : 'length'" :aria-label="typeDef(partsOf(c).base)?.params === 'precision' ? 'Precision and scale' : typeDef(partsOf(c).base)?.params === 'values' ? 'Values' : 'Length'" @input="patchColumn(c.id, { type: formatType(partsOf(c).base, ($event.target as HTMLInputElement).value) })">
              </div>
              <div class="ep-chips" role="group" aria-label="Column properties">
                <button v-for="f in CHIPS" :key="f.k" class="ep-chip" :class="['k-' + f.k, { on: c[f.k], auto: locked(c, f.k) }]" :title="f.title" :aria-pressed="!!c[f.k]" :disabled="!flagAllowed(c, f.k)" @click="toggle(c, f.k)">{{ f.label }}</button>
              </div>
              <p v-if="c.fk && refOfColumn(c.id)" class="ep-ref"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 8h9M9 5l3 3-3 3" /></svg>references {{ refOfColumn(c.id) }}</p>
              <p v-if="badColumn(c.id)" class="er-bad">{{ badColumn(c.id) }}</p>
            </article>
          </section>

          <button class="ep-addcol" @click="addColumn"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9" /></svg>Add column</button>
        </template>

        <template v-else-if="selEdge && relData">
          <section class="ep-group">
            <h3>Type</h3>
            <div class="ep-seg" role="radiogroup" aria-label="Relationship type">
              <button v-for="k in KINDS" :key="k.id" class="ep-seg-btn" role="radio" :aria-checked="relType === k.id" :class="{ on: relType === k.id }" :title="k.hint" @click="setType(k.id)">
                <svg class="ep-glyph" aria-hidden="true" viewBox="0 0 28 12"><path :d="GLYPH[k.id]" /></svg>{{ k.id }}
              </button>
            </div>
          </section>

          <section class="ep-group">
            <h3>Keys</h3>
            <div class="ep-keys">
              <template v-for="(row, i) in keyRows" :key="row.key">
                <svg v-if="i === 1" class="ep-down" aria-hidden="true" viewBox="0 0 16 16"><path d="M8 2.5v9M5 8.500l3 3 3-3" /></svg>
                <div class="ep-kr" :title="row.role">
                  <span v-if="row.role" class="ep-badge" :class="row.role === 'foreign key' ? 'fk' : 'pk'">{{ row.role === 'foreign key' ? 'FK' : 'PK' }}</span>
                  <span class="ep-kt">{{ nameOf(row.table) }}</span><span class="ep-kc">{{ colName(row.table, relData[row.key]) }}</span>
                </div>
              </template>
            </div>
            <p v-if="edgeBad(selEdge)" class="er-bad">{{ edgeBad(selEdge) }}. Fix a column type.</p>
          </section>

          <section v-if="refRole" class="ep-group">
            <h3>Referential actions</h3>
            <div class="ep-rules">
              <label class="ep-act">
                <span class="ep-act-lab"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 4.75h10M6 4.75V3.25h4v1.5M4.5 4.75l.55 8.25h5.9l.55-8.25" /></svg>On delete</span>
                <svg v-if="actionNow('onDelete') === 'no action'" class="ep-act-warn" aria-label="Warning" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.5" /><path d="M8 4.75v3.9M8 11.1v.01" /></svg>
                <select :value="actionNow('onDelete')" :data-act="actionNow('onDelete')" class="ep-act-sel" aria-label="On delete" :title="ACTION_HINT[actionNow('onDelete')]" @change="pickAction('onDelete', $event)">
                  <option v-for="a in REF_ACTIONS" :key="a" :value="a" :disabled="a === 'set null' && !setNullOk">{{ ACTION_LABEL[a] }}{{ a === 'set null' && !setNullOk ? ' (column is not null)' : '' }}</option>
                </select>
              </label>
              <label class="ep-act">
                <span class="ep-act-lab"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.5-3.55M13 2.75v2.5h-2.5" /></svg>On update</span>
                <svg v-if="actionNow('onUpdate') === 'no action'" class="ep-act-warn" aria-label="Warning" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.5" /><path d="M8 4.75v3.9M8 11.1v.01" /></svg>
                <select :value="actionNow('onUpdate')" :data-act="actionNow('onUpdate')" class="ep-act-sel" aria-label="On update" :title="ACTION_HINT[actionNow('onUpdate')]" @change="pickAction('onUpdate', $event)">
                  <option v-for="a in REF_ACTIONS" :key="a" :value="a" :disabled="a === 'set null' && !setNullOk">{{ ACTION_LABEL[a] }}{{ a === 'set null' && !setNullOk ? ' (column is not null)' : '' }}</option>
                </select>
              </label>
            </div>
            <p v-if="noActionWarn" class="er-warn">{{ noActionWarn }}</p>
          </section>

          <button class="ep-danger" @click="removeSelected"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 4.75h10M6 4.75V3.25h4v1.5M4.5 4.75l.55 8.25h5.9l.55-8.25M6.75 7v3.75M9.25 7v3.75" /></svg>Delete relationship</button>
        </template>

        <div v-else class="ep-none">
          <svg aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M2 6.500h12M6.500 6.500V13" /></svg>
          <p>Select a table or a relationship to edit it here.</p>
        </div>
        </div>
      </aside>
      <div ref="wrap" class="dc-canvas">
        <p v-if="failed" class="dc-fail">{{ failed }}</p>
        <VueFlow v-else :id="FLOW" v-model:nodes="nodes" v-model:edges="edges" :connection-mode="ConnectionMode.Loose" :delete-key-code="['Delete', 'Backspace']" :min-zoom="0.2" :max-zoom="2" :snap-to-grid="true" :snap-grid="[12, 12]" :zoom-on-double-click="false" :pan-on-drag="[1, 2]" :selection-key-code="true" :selection-mode="SelectionMode.Partial" :multi-selection-key-code="['Control', 'Meta', 'Shift']" @pane-context-menu="$event.preventDefault()" :default-marker-color="MarkerType.Arrow" @connect="onConnect" @node-drag-stop="fixSides" @edge-update="onEdgeUpdate" :edges-updatable="true" :edge-updater-radius="14" @edge-mouse-enter="hovered = $event.edge.id" @edge-mouse-leave="hovered = null">
          <template #node-table="p"><ErTableNode v-bind="p" /></template>
          <template #edge-er="p"><ErEdgeView v-bind="p" /></template>
          <Background :gap="24" :size="1.2" pattern-color="var(--divider)" />
          <Controls :show-interactive="false" position="bottom-right" />
        </VueFlow>
        <p v-if="notice" class="er-toast" role="alert">{{ notice }}</p>
        <p v-if="ready && !nodes.length" class="dc-empty">An empty data model. Add a table with the button above.</p>
      </div>
</div>
    <ErSeedDialog v-if="seedOpen && selTable && tableData?.domain" :name="tableData.name" :columns="tableData.columns" :rows="tableData.seed ?? []" @update:rows="(r) => setTable({ seed: r })" @close="seedOpen = false" />
  </div>
</template>
