<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { DRIVER_LABEL, MAX_ROWS, isRiskyWrite } from '@shared/databases'
import { cancelQuery, connectionOf, runQuery, setSql, type QueryTab } from '../databases'
import SqlEditor from './SqlEditor.vue'

/**
 * One SQL tab: the editor on top, what it returned below. Light on purpose: a query stops after 30 seconds and shows at most 1000 rows.
 * A DELETE or UPDATE with no WHERE asks for a second click, in the same spirit as the other destructive buttons.
 */
const props = defineProps<{ tab: QueryTab }>()
const sql = computed({ get: () => props.tab.sql, set: (v: string) => setSql(props.tab.id, v) })
const conn = computed(() => connectionOf(props.tab.connId))
const editor = ref<InstanceType<typeof SqlEditor> | null>(null)

// the editor and the results share the height: drag the bar between them
const top = ref(Math.round(window.innerHeight * 0.34))
let dragging = false
function onDown(e: PointerEvent) { dragging = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) }
function onMove(e: PointerEvent) {
  if (!dragging) return
  const box = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect()
  top.value = Math.round(Math.min(box.height - 120, Math.max(90, e.clientY - box.top)))
}
const onUp = () => { dragging = false }

// run: the selection when there is one, else everything
const armed = ref(false)
let disarm: number | undefined
const pendingText = ref<string | null>(null)
function run(selection: string | null = null): void {
  const text = (selection ?? props.tab.sql).trim()
  if (!text || props.tab.running) return
  if (isRiskyWrite(text) && !(armed.value && pendingText.value === text)) {
    armed.value = true; pendingText.value = text
    clearTimeout(disarm); disarm = window.setTimeout(() => { armed.value = false; pendingText.value = null }, 4000)
    return
  }
  clearTimeout(disarm); armed.value = false; pendingText.value = null
  void runQuery(props.tab.id, text)
}
watch(() => props.tab.sql, () => { armed.value = false; pendingText.value = null })
onBeforeUnmount(() => clearTimeout(disarm))

const r = computed(() => props.tab.result)
const summary = computed(() => {
  const x = r.value
  if (!x) return ''
  if (x.affected !== null) return `${x.command} · ${x.affected} ${x.affected === 1 ? 'row' : 'rows'} affected · ${x.ms} ms`
  const n = x.rows.length
  return `${n}${x.truncated ? '+' : ''} ${n === 1 ? 'row' : 'rows'} · ${x.ms} ms`
})
const show = (v: unknown): string => (v === null ? 'NULL' : typeof v === 'boolean' ? String(v) : String(v))
const isNum = (v: unknown) => typeof v === 'number'
</script>

<template>
  <div class="qp" :class="{ ro: conn?.readOnly }">
    <div class="qp-bar">
      <span v-if="conn" class="qp-conn" :title="`${conn.user}@${conn.host}:${conn.port}`">
        <i class="drv" :class="conn.driver">{{ conn.driver === 'postgres' ? 'Pg' : 'My' }}</i>
        <strong>{{ conn.name }}</strong>
        <small v-if="conn.database">{{ conn.database }}</small>
        <em v-if="conn.readOnly" class="qp-ro" title="This connection refuses anything that writes">read-only</em>
      </span>
      <span v-else class="qp-conn gone">This connection was deleted.</span>
      <span class="qp-grow"></span>
      <span v-if="summary && !tab.running" class="qp-sum">{{ summary }}</span>
      <button v-if="tab.running" class="qp-btn stop" title="Stop the query on the server" @click="cancelQuery(tab.id)">
        <svg aria-hidden="true" viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1" /></svg>Stop
      </button>
      <button v-else class="qp-btn run" :class="{ armed }" :disabled="!conn || !tab.sql.trim()" :title="armed ? 'This has no WHERE: it changes every row. Click again to run it' : 'Run (Ctrl+Enter). Runs only the selected text when there is a selection'" @click="run()">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M5 3.5v9l7-4.5z" /></svg>{{ armed ? 'No WHERE! Click again' : 'Run' }}
      </button>
    </div>

    <div class="qp-editor" :style="{ height: top + 'px' }">
      <SqlEditor v-if="conn" ref="editor" v-model="sql" :driver="conn.driver" @run="run" />
    </div>
    <div class="qp-split" role="separator" aria-orientation="horizontal" aria-label="Resize the editor" @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="onUp"></div>

    <div class="qp-out" aria-live="polite">
      <p v-if="tab.running" class="qp-note"><i class="spin"></i>Running on {{ conn ? DRIVER_LABEL[conn.driver] : 'the server' }}…</p>
      <div v-else-if="tab.error" class="qp-error" role="alert"><strong>The server said</strong><pre>{{ tab.error }}</pre></div>
      <template v-else-if="r">
        <div v-if="r.affected !== null" class="qp-note ok"><strong>{{ r.command }}</strong> done: {{ r.affected }} {{ r.affected === 1 ? 'row' : 'rows' }} affected.</div>
        <div v-else-if="!r.columns.length" class="qp-note">Done. It returned nothing to show.</div>
        <div v-else class="qp-grid">
          <table>
            <thead><tr><th class="n">#</th><th v-for="(c, i) in r.columns" :key="i" :title="c">{{ c }}</th></tr></thead>
            <tbody>
              <tr v-for="(row, ri) in r.rows" :key="ri">
                <td class="n">{{ ri + 1 }}</td>
                <td v-for="(v, ci) in row" :key="ci" :class="{ null: v === null, num: isNum(v) }" :title="v === null ? 'NULL' : String(v)">{{ show(v) }}</td>
              </tr>
              <tr v-if="!r.rows.length"><td class="n"></td><td :colspan="r.columns.length" class="none">No rows.</td></tr>
            </tbody>
          </table>
          <p v-if="r.truncated" class="qp-cut">Showing the first {{ MAX_ROWS }} rows. Add a LIMIT or a WHERE to see others.</p>
        </div>
      </template>
      <p v-else class="qp-note idle">Write a query above and press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>.</p>
    </div>
  </div>
</template>
