<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isRiskyWrite } from '@shared/databases'
import { cancelQuery, connectionOf, dbs, dock, loadCompletion, runQuery, setSql, type QueryTab } from '../databases'
import QueryHistory from './QueryHistory.vue'
import SqlEditor from './SqlEditor.vue'
import DriverIcon from './DriverIcon.vue'

/**
 * One SQL tab: the editor. What it returned shows in the results strip along the bottom of the window. Light on purpose: a query stops after 30 seconds and shows at most 1000 rows.
 * A DELETE or UPDATE with no WHERE asks for a second click, in the same spirit as the other destructive buttons.
 */
const props = defineProps<{ tab: QueryTab }>()
const sql = computed({ get: () => props.tab.sql, set: (v: string) => setSql(props.tab.id, v) })
const conn = computed(() => connectionOf(props.tab.connId))
// what the editor suggests: loaded once per connection, in the background
const allNames = computed(() => dbs.complete[props.tab.connId])
// a tab of one schema suggests only that schema's tables
const names = computed(() => { const n = allNames.value; const sc = props.tab.schema; return n && sc ? (sc in n ? { [sc]: n[sc]! } : {}) : n })
const defaultSchema = computed(() => props.tab.schema ?? (conn.value?.driver === 'mysql' ? conn.value.database || undefined : 'public'))
watch(() => props.tab.connId, (id) => void loadCompletion(id), { immediate: true })
const editor = ref<InstanceType<typeof SqlEditor> | null>(null)

// run: the selection when there is one, else everything
const history = ref(false)
function useHistory(text: string): void { setSql(props.tab.id, text); history.value = false; editor.value?.focus() }
const closeHistory = () => { history.value = false }
onMounted(() => window.addEventListener('click', closeHistory))
onBeforeUnmount(() => window.removeEventListener('click', closeHistory))
const armed = ref(false)
let disarm: number | undefined
const pendingText = ref<string | null>(null)
function run(selection: string | null = null): void {
  const text = (selection ?? editor.value?.current() ?? props.tab.sql).trim() // the selection, else the statement under the cursor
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

</script>

<template>
  <div class="qp" :class="{ ro: conn?.readOnly }">
    <div class="qp-bar">
      <span v-if="conn" class="qp-conn" :title="`${conn.user}@${conn.host}:${conn.port}`">
        <DriverIcon :driver="conn.driver" />
        <strong>{{ conn.name }}</strong>
        <small v-if="tab.schema" class="qp-schema" title="This tab runs in this schema: no need to write it before a table">{{ tab.schema }}</small>
        <small v-else-if="conn.database">{{ conn.database }}</small>
        <em v-if="conn.readOnly" class="qp-ro" title="This connection refuses anything that writes">read-only</em>
      </span>
      <span v-else class="qp-conn gone">This connection was deleted.</span>
      <span class="qp-grow"></span>
      <button v-if="dock.hidden && (tab.result || tab.error || tab.running || dbs.pins.length)" class="qp-btn ghost" title="Open the results panel again" @click="dock.hidden = false">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 3.5h11v9h-11zM2.5 9h11" /></svg>Results
      </button>
      <span class="qp-hist">
        <button class="qp-btn ghost" :class="{ on: history }" :disabled="!conn" title="What you ran on this connection" @click.stop="history = !history">
          <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 8a5.5 5.5 0 1 0 1.7-4M2.5 2.5v3h3M8 5v3.25l2 1.25" /></svg>History
        </button>
        <QueryHistory v-if="history && conn" :conn-id="conn.id" @use="useHistory" @close="history = false" />
      </span>
      <button v-if="tab.running" class="qp-btn stop" title="Stop the query on the server" @click="cancelQuery(tab.id)">
        <svg aria-hidden="true" viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1" /></svg>Stop
      </button>
      <button v-else class="qp-btn run" :class="{ armed }" :disabled="!conn || !tab.sql.trim()" :title="armed ? 'This has no WHERE: it changes every row. Click again to run it' : 'Run (Ctrl+Enter): the selected text, or else the statement the cursor is in (it ends at a ;)'" @click="run()">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M5 3.5v9l7-4.5z" /></svg>{{ armed ? 'No WHERE! Click again' : 'Run' }}
      </button>
    </div>

    <div class="qp-editor">
      <SqlEditor v-if="conn" ref="editor" v-model="sql" :driver="conn.driver" :names="names" :default-schema="defaultSchema" @run="run" />
    </div>
  </div>
</template>
