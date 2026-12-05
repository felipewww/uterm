<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { DRIVER_LABEL } from '@shared/databases'
import { alterProblem, alterSteps, type EditColumn } from '@shared/alter'
import { TYPE_GROUPS } from '@shared/columnTypes'
import { clean, connectionOf, openTable, tableChanged, type QueryTab } from '../databases'
import DriverIcon from './DriverIcon.vue'

/**
 * The editor of one table: its columns with type, keys, null and default. Changes are only drafted here: "Review" lists the exact statements, and
 * Apply runs them (all or nothing on PostgreSQL; one by one on MySQL). A step that loses data asks for a second click.
 */
const props = defineProps<{ tab: QueryTab }>()
const target = computed(() => props.tab.table!)
const conn = computed(() => connectionOf(props.tab.connId))
const driver = computed(() => conn.value?.driver ?? 'postgres')

const loading = ref(true)
const loadError = ref('')
const original = ref<EditColumn[]>([])
const rows = reactive<EditColumn[]>([])
const pkName = ref<string | null>(null)
const tableName = ref('')

async function load(): Promise<void> {
  loading.value = true; loadError.value = ''
  try {
    const r = await window.echo.databases.describe({ id: props.tab.connId, schema: target.value.schema, table: target.value.name }) as { columns: Array<{ name: string; type: string; nullable: boolean; pk: boolean; auto: boolean; default: string | null }>; pkName: string | null }
    original.value = r.columns.map((c): EditColumn => ({ orig: c.name, name: c.name, type: c.type, notNull: !c.nullable || c.pk, pk: c.pk, auto: c.auto, default: c.default ?? '' }))
    rows.splice(0, rows.length, ...original.value.map((c) => ({ ...c })))
    pkName.value = r.pkName; tableName.value = target.value.name
    error.value = ''; armed.value = false
  } catch (e) { loadError.value = clean(e) } finally { loading.value = false }
}
onMounted(() => void load())
watch(() => props.tab.id, () => void load())

const kinds = TYPE_GROUPS.flatMap((g) => g.types).map((t) => (t.params ? `${t.id}(${t.start ?? ''})` : t.id))
const blank = (): EditColumn => ({ name: '', type: 'varchar(255)', notNull: false, pk: false, auto: false, default: '' })
const add = () => { if (rows.length < 400) rows.push(blank()) }
function drop(i: number): void { const c = rows[i]!; if (c.orig) c.dropped = !c.dropped; else rows.splice(i, 1) }
const stateOf = (c: EditColumn): '' | 'new' | 'dropped' | 'changed' => {
  if (!c.orig) return 'new'
  if (c.dropped) return 'dropped'
  const o = original.value.find((x) => x.name === c.orig)
  return !o || o.name !== c.name.trim() || o.type.trim().toLowerCase() !== c.type.trim().toLowerCase() || o.notNull !== (c.notNull || c.pk) || o.pk !== c.pk || o.auto !== c.auto || o.default.trim() !== c.default.trim() ? 'changed' : ''
}
const shown = computed(() => rows)
// a column row that was never touched is not a column
const effective = computed(() => rows.filter((c) => c.orig || c.name.trim()).map((c) => ({ ...c, name: c.name.trim() })))
const problem = computed(() => alterProblem(original.value, effective.value, tableName.value))
const steps = computed(() => (problem.value ? [] : alterSteps(driver.value, target.value.schema, target.value.name, tableName.value, original.value, effective.value, pkName.value)))
const dirty = computed(() => steps.value.length > 0 || !!problem.value && (effective.value.some((c) => stateOf(c) !== '') || tableName.value.trim() !== target.value.name))
const risky = computed(() => steps.value.filter((s) => s.risky))

const busy = ref(false)
const error = ref('')
const armed = ref(false)
let disarm: number | undefined
async function apply(): Promise<void> {
  if (!steps.value.length || busy.value) return
  if (risky.value.length && !armed.value) { armed.value = true; window.clearTimeout(disarm); disarm = window.setTimeout(() => { armed.value = false }, 5000); return }
  busy.value = true; error.value = ''; armed.value = false
  const renamed = tableName.value.trim() !== target.value.name
  try {
    await window.echo.databases.ddl({ id: props.tab.connId, statements: steps.value.map((s) => s.sql) })
    await tableChanged(props.tab.connId, target.value.schema, target.value.name)
    if (renamed) { const t = props.tab; t.table = { schema: target.value.schema, name: tableName.value.trim() }; t.title = tableName.value.trim() }
    await load()
  } catch (e) { error.value = clean(e); await tableChanged(props.tab.connId, target.value.schema, target.value.name).catch(() => undefined) } finally { busy.value = false }
}
function revert(): void { rows.splice(0, rows.length, ...original.value.map((c) => ({ ...c }))); tableName.value = target.value.name; error.value = ''; armed.value = false }
onBeforeUnmount(() => window.clearTimeout(disarm))
</script>

<template>
  <div class="te">
    <header class="te-bar">
      <span v-if="conn" class="qp-conn"><DriverIcon :driver="conn.driver" /><strong>{{ conn.name }}</strong><small>{{ target.schema }}</small></span>
      <span class="qp-grow"></span>
      <button class="qp-btn ghost" title="Read the table again, dropping what you changed here" :disabled="loading || busy" @click="load">Reload</button>
      <button class="qp-btn ghost" title="Its first rows, in a SQL tab" @click="openTable(tab.connId, target.schema, target.name)">Show rows</button>
    </header>

    <p v-if="loadError" class="csd-error te-msg" role="alert">{{ loadError }}</p>
    <div v-else-if="loading" class="te-msg"><i class="spin"></i> Reading the table…</div>
    <div v-else class="te-body">
      <label class="te-name"><span>Table</span><input v-model="tableName" spellcheck="false" maxlength="63" aria-label="Table name" /><small>{{ conn ? DRIVER_LABEL[conn.driver] : '' }}</small></label>
      <p v-if="conn?.readOnly" class="csd-note">This connection is read-only: you can look, but the server refuses changes.</p>

      <div class="ctd-grid te-grid" role="group" aria-label="Columns">
        <div class="ctd-row ctd-headrow"><span>Column</span><span>Type</span><span title="Primary key">PK</span><span title="Counts up by itself">Auto</span><span title="Not null">NN</span><span>Default</span><span></span></div>
        <div v-for="(c, i) in shown" :key="c.orig ?? `new${i}`" class="ctd-row te-row" :class="stateOf(c)">
          <input v-model="c.name" spellcheck="false" maxlength="63" :disabled="c.dropped" :aria-label="`Name of ${c.orig ?? 'new column'}`" placeholder="name" />
          <input v-model="c.type" list="te-types" spellcheck="false" :disabled="c.dropped" :aria-label="`Type of ${c.name || 'column'}`" />
          <input v-model="c.pk" type="checkbox" :disabled="c.dropped" :aria-label="`${c.name || 'column'} is a primary key`" />
          <input v-model="c.auto" type="checkbox" :disabled="c.dropped" :aria-label="`${c.name || 'column'} counts up by itself`" />
          <input :checked="c.notNull || c.pk" type="checkbox" :disabled="c.pk || c.dropped" :aria-label="`${c.name || 'column'} is not null`" @change="c.notNull = ($event.target as HTMLInputElement).checked" />
          <input v-model="c.default" spellcheck="false" :disabled="c.auto || c.dropped" placeholder="none" :aria-label="`Default of ${c.name || 'column'}`" />
          <button type="button" class="ctd-x" :title="c.orig ? (c.dropped ? 'Keep this column' : 'Drop this column') : 'Remove'" :aria-label="c.dropped ? `Keep ${c.name}` : `Drop ${c.name || 'column'}`" @click="drop(rows.indexOf(c))">
            <svg v-if="c.dropped" aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>
            <svg v-else aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg>
          </button>
        </div>
        <datalist id="te-types"><option v-for="k in kinds" :key="k" :value="k" /></datalist>
        <button type="button" class="btn small ctd-add" @click="add">+ Add column</button>
      </div>

      <section v-if="dirty" class="te-review" aria-label="What will run">
        <h3>{{ steps.length }} {{ steps.length === 1 ? 'statement' : 'statements' }} to run</h3>
        <p v-if="problem" class="csd-note">{{ problem }}</p>
        <pre v-else class="ctd-sql">{{ steps.map((s) => s.sql).join('\n') }}</pre>
        <ul v-if="risky.length" class="te-risk"><li v-for="s in risky" :key="s.sql">{{ s.why }}</li></ul>
        <p v-if="error" class="csd-error" role="alert">{{ error }}</p>
        <div class="te-acts">
          <span class="te-hint">{{ driver === 'postgres' ? 'All or nothing: if one fails, none is applied.' : 'MySQL cannot undo a change: they run one after the other.' }}</span>
          <button class="btn" :disabled="busy" @click="revert">Revert</button>
          <button class="btn primary" :class="{ armed }" :disabled="!steps.length || busy || !!problem" @click="apply">{{ busy ? 'Applying…' : armed ? 'Click again: this loses data' : `Apply ${steps.length}` }}</button>
        </div>
      </section>
    </div>
  </div>
</template>
