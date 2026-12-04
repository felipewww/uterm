<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { DEFAULT_ROWS, DRIVER_LABEL, MAX_ROWS, displayUpdate, fromTable, toCsv, type DbResult } from '@shared/databases'
import { cancelPin, cancelQuery, clean, connectionOf, dbs, dock, pinResult, reloadPin, resolveEdit, runQuery, saveEdits, unpin, type EditTarget } from '../databases'
import { notify } from '../store'

/**
 * What the current SQL tab returned, along the whole bottom of the window (under the list and the side panel too), like the result pane of
 * a database client. Pin a result to keep it here while you run other queries; Reload runs its query again and updates it. Drag the top edge to resize.
 */
const tab = computed(() => dbs.tabs.find((t) => t.id === dbs.current) ?? null)
const pin = computed(() => dbs.pins.find((p) => p.id === dbs.view) ?? null)
const liveOut = computed(() => !!tab.value && (tab.value.running || !!tab.value.error || !!tab.value.result))
const open = computed(() => !dock.hidden && (liveOut.value || dbs.pins.length > 0))

/** What the strip shows now: a pin, or the last run of the tab on screen. */
const shown = computed(() => {
  const p = pin.value
  if (p) return { running: p.running, error: p.error, result: p.result as DbResult | null, connId: p.connId, label: p.sql, at: p.at }
  const t = tab.value
  return { running: !!t?.running, error: t?.error ?? '', result: (t?.result ?? null) as DbResult | null, connId: t?.connId ?? '', label: t?.ranSql ?? '', at: 0 }
})
const conn = computed(() => connectionOf(shown.value.connId))
const summary = computed(() => {
  const x = shown.value.result
  if (!x) return ''
  if (x.affected !== null) return `${x.command} · ${x.affected} ${x.affected === 1 ? 'row' : 'rows'} affected · ${x.ms} ms`
  const n = x.rows.length
  return `${n}${x.truncated ? '+' : ''} ${n === 1 ? 'row' : 'rows'} · ${x.ms} ms`
})
const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago` }
const show = (v: unknown): string => (v === null ? 'NULL' : String(v))
const canPin = computed(() => !pin.value && !!tab.value?.result && !!tab.value.ranSql && dbs.pins.length < 12)
/** Saves the rows as shown (in the sorted order) to a .csv file. A BOM first, so Excel reads the accents. */
function exportCsv(): void {
  const res = shown.value.result
  if (!res) return
  const csv = toCsv(res.columns, order.value.map((i) => res.rows[i]!))
  const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url; a.download = `${fromTable(shown.value.label) ?? 'result'}-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
const canExport = computed(() => !shown.value.running && !!shown.value.result?.columns.length)
const canReload = computed(() => !shown.value.running && !!shown.value.label)
const sameAsPinned = computed(() => !pin.value && !!tab.value && dbs.pins.some((p) => p.connId === tab.value!.connId && p.sql === tab.value!.ranSql && p.result === tab.value!.result))

function reload(): void {
  // with edits waiting, the first click only warns: reloading would throw them away
  if (pendingCount.value && !armedReload.value) { armedReload.value = true; setTimeout(() => { armedReload.value = false }, 3500); return }
  armedReload.value = false
  if (pin.value) void reloadPin(pin.value.id)
  else if (tab.value?.ranSql) void runQuery(tab.value.id, tab.value.ranSql)
}
const armedReload = ref(false)

// ---- sorting: click a header (ascending, descending, none). It orders the rows already loaded; row numbers of edits stay with their row ----
const sort = ref<{ ci: number; dir: 1 | -1 } | null>(null)
function sortBy(ci: number): void {
  const s = sort.value
  sort.value = !s || s.ci !== ci ? { ci, dir: 1 } : s.dir === 1 ? { ci, dir: -1 } : null
}
const order = computed<number[]>(() => {
  const rows = shown.value.result?.rows ?? []
  const idx = rows.map((_, i) => i)
  const s = sort.value
  if (!s) return idx
  const cmp = (a: unknown, b: unknown): number => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' }))
  return idx.sort((x, y) => {
    const a = rows[x]![s.ci]; const b = rows[y]![s.ci]
    if (a === null || a === undefined) return b === null || b === undefined ? x - y : 1 // NULL goes last either way
    if (b === null || b === undefined) return -1
    return cmp(a, b) * s.dir || x - y
  })
})

// ---- editing cells: double-click, type, then review and run the UPDATEs ----
const edit = ref<EditTarget | null>(null)
let editToken = 0
watch(() => [shown.value.result, shown.value.label, shown.value.connId] as const, async ([res, sql, connId]) => {
  const mine = ++editToken
  edit.value = null; editing.value = null; review.value = false; sort.value = null
  if (!res || res.affected !== null || !res.columns.length) return
  const t = await resolveEdit(connId, sql, res)
  if (mine === editToken) edit.value = t
}, { immediate: true })
/** The changes waiting for each result (kept while you look at another one, gone with the result when a new run replaces it). */
const pendings = reactive(new WeakMap<object, Record<string, string | null>>())
const NONE: Record<string, string | null> = {}
const pending = computed(() => (shown.value.result ? pendings.get(shown.value.result) ?? NONE : NONE))
const pendingCount = computed(() => Object.keys(pending.value).length)
const target = computed(() => (edit.value?.ok ? edit.value : null))
const readOnlyReason = computed(() => (edit.value && !edit.value.ok && shown.value.result?.columns.length ? edit.value.reason : ''))
const canEditCell = (ci: number, v: unknown) => !!target.value?.editable[ci] && !(typeof v === 'string' && v.startsWith('\\x') && v.endsWith('…'))

const editing = ref<{ ri: number; ci: number } | null>(null)
const draft = ref('')
const draftNull = ref(false)
async function startEdit(ri: number, ci: number): Promise<void> {
  const res = shown.value.result
  if (!res || !canEditCell(ci, res.rows[ri]![ci])) return
  const k = `${ri}:${ci}`
  const was = k in pending.value ? pending.value[k] : (res.rows[ri]![ci] === null ? null : String(res.rows[ri]![ci]))
  editing.value = { ri, ci }; draft.value = was ?? ''; draftNull.value = was === null
  await nextTick()
  const el = document.querySelector<HTMLInputElement>('.cell-edit')
  el?.focus(); el?.select()
}
function commitEdit(): void {
  const e = editing.value; const res = shown.value.result
  editing.value = null
  if (!e || !res) return
  const k = `${e.ri}:${e.ci}`
  const orig = res.rows[e.ri]![e.ci]
  const origText = orig === null ? null : String(orig)
  const next = draftNull.value ? null : draft.value
  if (!pendings.has(res)) pendings.set(res, {})
  const mine = pendings.get(res)!
  if (next === origText) delete mine[k]; else mine[k] = next
}
const setNull = () => { draftNull.value = true; commitEdit() }
const isChanged = (ri: number, ci: number) => `${ri}:${ci}` in pending.value
const cellText = (ri: number, ci: number, v: unknown): string => (isChanged(ri, ci) ? (pending.value[`${ri}:${ci}`] === null ? 'NULL' : String(pending.value[`${ri}:${ci}`])) : show(v))
const cellNull = (ri: number, ci: number, v: unknown) => (isChanged(ri, ci) ? pending.value[`${ri}:${ci}`] === null : v === null)
const discard = () => { const res = shown.value.result; if (res) pendings.delete(res); review.value = false; saveError.value = '' }

const review = ref(false)
const saving = ref(false)
const saveError = ref('')
/** What will run, one line per row, to read before pressing Run query. */
const statements = computed(() => {
  const t = target.value; const res = shown.value.result; const c = conn.value
  if (!t || !res || !c) return []
  const byRow = new Map<number, Record<string, string | null>>()
  for (const [k, v] of Object.entries(pending.value)) { const [ri, ci] = k.split(':').map(Number) as [number, number]; byRow.set(ri, { ...(byRow.get(ri) ?? {}), [res.columns[ci]!]: v }) }
  return [...byRow].map(([ri, set]) => displayUpdate(c.driver, t.schema, t.table, { key: Object.fromEntries(t.pk.map((n, i) => [n, res.rows[ri]![t.pkIdx[i]!] as string | number | boolean])), set }))
})
async function runEdits(): Promise<void> {
  const t = target.value; const res = shown.value.result
  if (!t || !res || saving.value) return
  saving.value = true; saveError.value = ''
  try {
    const n = await saveEdits(shown.value.connId, t, res, { ...pending.value })
    notify('info', `Saved: ${n} ${n === 1 ? 'row' : 'rows'} updated.`, 4000)
    discard()
    if (pin.value) void reloadPin(pin.value.id); else if (tab.value?.ranSql) void runQuery(tab.value.id, tab.value.ranSql) // read it back, so what shows is what is in the database
  } catch (e) { saveError.value = clean(e) } finally { saving.value = false }
}
function stop(): void { if (pin.value) void cancelPin(pin.value.id); else if (tab.value) void cancelQuery(tab.value.id) }

let dragging = false
function onDown(e: PointerEvent) { dragging = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) }
function onMove(e: PointerEvent) {
  if (!dragging) return
  const stage = (e.currentTarget as HTMLElement).closest('.stage')!.getBoundingClientRect()
  dock.height = Math.round(Math.min(stage.height - 150, Math.max(110, stage.bottom - e.clientY)))
}
const onUp = () => { dragging = false }
</script>

<template>
  <section v-if="open" class="results-dock terminal-card" :style="{ height: dock.height + 'px' }" aria-label="Results">
    <div class="rd-grip" role="separator" aria-orientation="horizontal" aria-label="Resize the results" @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="onUp"></div>
    <header class="rd-head">
      <div class="rd-acts">
        <template v-if="pendingCount">
          <button class="rd-btn primary" title="See the UPDATEs these edits will run" @click="review = !review">Review {{ pendingCount }} {{ pendingCount === 1 ? 'change' : 'changes' }}</button>
          <button class="rd-btn" title="Throw the edits away" @click="discard">Discard</button>
        </template>
        <button v-if="shown.running" class="rd-btn stop" title="Stop the query on the server" @click="stop">Stop</button>
        <button v-if="canPin" class="rd-btn" :disabled="sameAsPinned" :title="sameAsPinned ? 'This result is already pinned' : 'Keep this result here while you run other queries'" @click="pinResult(tab!.id)">
          <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M9.5 2.5 13.5 6.5 11 7l-2.5 2.5.5 2-1 1-2.5-2.5L3 13.5M6.5 9.5 3.5 6.5l1-1 2 .5L9 3.5z" /></svg>Pin
        </button>
        <button v-if="canReload" class="rd-btn" :class="{ armed: armedReload }" :title="pin ? 'Run this pinned query again and update it' : 'Run the same query again'" @click="reload">
          <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3" /></svg>{{ armedReload ? `Drop ${pendingCount} edits and reload?` : 'Reload' }}
        </button>
        <button v-if="canExport" class="rd-btn" title="Save these rows as a CSV file (in the order shown)" @click="exportCsv">CSV</button>
        <button v-if="pin" class="rd-btn" title="Remove this pinned result for good" @click="unpin(pin.id)">Unpin</button>
        <button class="rd-x" title="Close the results panel. Pinned results stay, and it opens again with the next run" aria-label="Close the results panel" @click="dock.hidden = true"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>
      </div>
      <div class="rd-chips" role="tablist" aria-label="Results">
        <button class="rd-chip" role="tab" :aria-selected="!pin" :class="{ on: !pin }" title="The last run of this SQL tab" @click="dbs.view = 'live'">
          <i v-if="tab?.running" class="spin"></i>Results
        </button>
        <button v-for="p in dbs.pins" :key="p.id" class="rd-chip pinned" role="tab" :aria-selected="pin?.id === p.id" :class="{ on: pin?.id === p.id }" :title="`${connectionOf(p.connId)?.name ?? 'deleted connection'}\n${p.sql}`" @click="dbs.view = p.id">
          <i v-if="p.running" class="spin"></i>
          <svg v-else aria-hidden="true" viewBox="0 0 16 16"><path d="M9.5 2.5 13.5 6.5 11 7l-2.5 2.5.5 2-1 1-2.5-2.5L3 13.5M6.5 9.5 3.5 6.5l1-1 2 .5L9 3.5z" /></svg>
          <span>{{ p.title }}</span>
        </button>
      </div>
      <span class="rd-grow"></span>
      <span v-if="pin && shown.at" class="rd-sum" title="When this pinned result was last read">{{ ago(shown.at) }}</span>
      <span v-if="readOnlyReason && !shown.running" class="rd-ro" :title="readOnlyReason">read-only</span>
      <span v-else-if="target && !pendingCount && !shown.running" class="rd-hint">double-click a cell to edit</span>
      <span v-if="summary && !shown.running" class="rd-sum">{{ summary }}</span>
    </header>
    <div v-if="review && pendingCount" class="rd-review" role="dialog" aria-label="Review the changes">
      <strong>These run in one transaction. If any fails, none is kept.</strong>
      <pre>{{ statements.join('\n') }}</pre>
      <p v-if="saveError" class="rd-review-err" role="alert">{{ saveError }}</p>
      <div class="rd-review-acts"><button class="btn small" @click="review = false">Back</button><button class="btn primary small" :disabled="saving" @click="runEdits">{{ saving ? 'Running…' : 'Run query' }}</button></div>
    </div>
    <div class="qp-out" aria-live="polite">
      <p v-if="shown.running" class="qp-note"><i class="spin"></i>Running on {{ conn ? DRIVER_LABEL[conn.driver] : 'the server' }}…</p>
      <div v-else-if="shown.error" class="qp-error" role="alert"><strong>The server said</strong><pre>{{ shown.error }}</pre></div>
      <template v-else-if="shown.result">
        <div v-if="shown.result.affected !== null" class="qp-note ok"><strong>{{ shown.result.command }}</strong> done: {{ shown.result.affected }} {{ shown.result.affected === 1 ? 'row' : 'rows' }} affected.</div>
        <div v-else-if="!shown.result.columns.length" class="qp-note">Done. It returned nothing to show.</div>
        <div v-else class="qp-grid">
          <table>
            <thead><tr><th class="n">#</th><th v-for="(c, i) in shown.result.columns" :key="i" class="sortable" :class="{ sorted: sort?.ci === i }" :title="`Sort by ${c}`" :aria-sort="sort?.ci === i ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'" @click="sortBy(i)">{{ c }}<i v-if="sort?.ci === i" class="sort-ind">{{ sort.dir === 1 ? '▲' : '▼' }}</i></th></tr></thead>
            <tbody>
              <tr v-for="(ri, pos) in order" :key="ri">
                <td class="n">{{ pos + 1 }}</td>
                <td
                  v-for="(v, ci) in shown.result.rows[ri]" :key="ci" :class="{ null: cellNull(ri, ci, v), num: typeof v === 'number' && !isChanged(ri, ci), editable: canEditCell(ci, v), changed: isChanged(ri, ci), editing: editing?.ri === ri && editing?.ci === ci }"
                  :title="isChanged(ri, ci) ? `Was: ${v === null ? 'NULL' : String(v)}. Double-click to edit again` : canEditCell(ci, v) ? 'Double-click to edit' : v === null ? 'NULL' : String(v)" @dblclick="startEdit(ri, ci)"
                >
                  <span v-if="editing?.ri === ri && editing?.ci === ci" class="cell-box">
                    <input v-model="draft" class="cell-edit" :disabled="draftNull" :placeholder="draftNull ? 'NULL' : ''" spellcheck="false" @keydown.enter.prevent="commitEdit" @keydown.esc.stop.prevent="editing = null" @blur="commitEdit" @input="draftNull = false" @dblclick.stop />
                    <button class="cell-null" title="Set the cell to NULL" @mousedown.prevent @click="setNull">NULL</button>
                  </span>
                  <template v-else>{{ cellText(ri, ci, v) }}</template>
                </td>
              </tr>
              <tr v-if="!shown.result.rows.length"><td class="n"></td><td :colspan="shown.result.columns.length" class="none">No rows.</td></tr>
            </tbody>
          </table>
          <p v-if="shown.result.truncated" class="qp-cut">Showing the first {{ shown.result.cap ?? DEFAULT_ROWS }} rows. {{ (shown.result.cap ?? DEFAULT_ROWS) < MAX_ROWS ? `Add a LIMIT (up to ${MAX_ROWS}) to see more.` : 'Add a WHERE to narrow it down.' }}</p>
        </div>
      </template>
      <p v-else class="qp-note idle">Run a query to see it here. Pinned results stay while you do.</p>
    </div>
  </section>
</template>
