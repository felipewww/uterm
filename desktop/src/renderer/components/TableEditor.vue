<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { alterProblem, alterSteps, fkChanged, fkProblem, FK_ACTIONS, type EditColumn, type EditFk } from '@shared/alter'
import { TYPE_GROUPS } from '@shared/columnTypes'
import { clean, columnsOf, connectionOf, dbs, loadColumns, openTable, tableChanged, type QueryTab } from '../databases'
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
const originalFks = ref<EditFk[]>([])
const fks = reactive<EditFk[]>([])
const tableName = ref('')

async function load(): Promise<void> {
  loading.value = true; loadError.value = ''
  try {
    const r = await window.echo.databases.describe({ id: props.tab.connId, schema: target.value.schema, table: target.value.name }) as { columns: Array<{ name: string; type: string; nullable: boolean; pk: boolean; auto: boolean; default: string | null }>; pkName: string | null; fks: Array<{ name: string; pairs: Array<{ col: string; ref: string }>; refSchema: string; refTable: string; onDelete: string; onUpdate: string }> }
    original.value = r.columns.map((c): EditColumn => ({ orig: c.name, name: c.name, type: c.type, notNull: !c.nullable || c.pk, pk: c.pk, auto: c.auto, default: c.default ?? '' }))
    rows.splice(0, rows.length, ...original.value.map((c) => ({ ...c })))
    originalFks.value = (r.fks ?? []).map((f): EditFk => ({ orig: f.name, name: f.name, pairs: f.pairs.map((p) => ({ ...p })), refSchema: f.refSchema, refTable: f.refTable, onDelete: f.onDelete as EditFk['onDelete'], onUpdate: f.onUpdate as EditFk['onUpdate'] }))
    fks.splice(0, fks.length, ...originalFks.value.map((f) => ({ ...f, pairs: f.pairs.map((p) => ({ ...p })) })))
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
const liveNames = computed(() => effective.value.filter((c) => !c.dropped).map((c) => c.name))
const origToNow = computed(() => new Map(effective.value.filter((c) => c.orig && !c.dropped).map((c) => [c.orig!, c.name])))
const problem = computed(() => alterProblem(original.value, effective.value, tableName.value) ?? fkProblem(originalFks.value, fks, liveNames.value, origToNow.value))
const steps = computed(() => (problem.value ? [] : alterSteps(driver.value, target.value.schema, target.value.name, tableName.value, original.value, effective.value, pkName.value, originalFks.value, fks)))
const fkTouched = computed(() => fks.some((f) => fkState(f) !== ''))
const dirty = computed(() => steps.value.length > 0 || !!problem.value && (effective.value.some((c) => stateOf(c) !== '') || tableName.value.trim() !== target.value.name || fkTouched.value))

// foreign keys
function fkState(f: EditFk): '' | 'new' | 'dropped' | 'changed' {
  if (!f.orig) return 'new'
  if (f.dropped) return 'dropped'
  return fkChanged(f, originalFks.value.find((x) => x.name === f.orig)) ? 'changed' : ''
}
const fkAt = (c: EditColumn): EditFk[] => fks.filter((f) => !f.dropped && f.pairs.some((p) => p.col === (c.orig && !fkChanged(f, originalFks.value.find((x) => x.name === f.orig)) ? c.orig : c.name.trim())))
const fkTip = (f: EditFk): string => `${f.name} → ${f.refSchema}.${f.refTable}(${f.pairs.map((p) => p.ref).join(', ')})`
/** Every table of the connection, as `schema.table`, for the "points to" list. */
const tables = computed(() => (dbs.trees[props.tab.connId]?.schemas ?? []).flatMap((sc) => sc.tables.filter((t) => t.kind === 'table').map((t) => ({ key: `${sc.name}\u0000${t.name}`, schema: sc.name, table: t.name, label: `${sc.name}.${t.name}` }))))
const refKey = (f: EditFk) => (f.refTable ? `${f.refSchema}\u0000${f.refTable}` : '')
function pickTable(f: EditFk, key: string): void {
  const [sc, tb] = key.split('\u0000'); f.refSchema = sc ?? ''; f.refTable = tb ?? ''
  for (const p of f.pairs) p.ref = ''
  if (sc && tb) void loadColumns(props.tab.connId, sc, tb)
}
function refColumns(f: EditFk): string[] {
  if (!f.refTable) return []
  const c = columnsOf(props.tab.connId, f.refSchema, f.refTable)
  return Array.isArray(c) ? c.map((x) => x.name) : []
}
function addFk(): void {
  const n = target.value.name
  let i = 1; const used = new Set(fks.map((f) => f.name))
  while (used.has(`${n}_fk${i}`)) i++
  fks.push({ name: `${n}_fk${i}`, pairs: [{ col: '', ref: '' }], refSchema: '', refTable: '', onDelete: 'NO ACTION', onUpdate: 'NO ACTION' })
}
function dropFk(f: EditFk): void { if (f.orig) f.dropped = !f.dropped; else fks.splice(fks.indexOf(f), 1) }
onMounted(() => { for (const f of originalFks.value) if (f.refTable) void loadColumns(props.tab.connId, f.refSchema, f.refTable) })
watch(originalFks, (list) => { for (const f of list) if (f.refTable) void loadColumns(props.tab.connId, f.refSchema, f.refTable) })
const risky = computed(() => steps.value.filter((s) => s.risky))

const showSql = ref(true)
const columnCount = computed(() => rows.filter((c) => !c.dropped).length)
const changeCount = computed(() => rows.filter((c) => stateOf(c) !== '').length + fks.filter((f) => fkState(f) !== '').length + (tableName.value.trim() !== target.value.name ? 1 : 0))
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
function revert(): void { rows.splice(0, rows.length, ...original.value.map((c) => ({ ...c }))); fks.splice(0, fks.length, ...originalFks.value.map((f) => ({ ...f, pairs: f.pairs.map((p) => ({ ...p })) }))); tableName.value = target.value.name; error.value = ''; armed.value = false }
onBeforeUnmount(() => window.clearTimeout(disarm))
</script>

<template>
  <div class="te">
    <header class="te-bar">
      <span v-if="conn" class="te-crumb"><DriverIcon :driver="conn.driver" /><span>{{ conn.name }}</span><i>/</i><span>{{ target.schema }}</span></span>
      <span class="qp-grow"></span>
      <button class="qp-btn ghost" title="Read the table again, dropping what you changed here" :disabled="loading || busy" @click="load">Reload</button>
      <button class="qp-btn ghost" title="Its first rows, in a SQL tab" @click="openTable(tab.connId, target.schema, target.name)">Show rows</button>
    </header>

    <p v-if="loadError" class="csd-error te-msg" role="alert">{{ loadError }}</p>
    <div v-else-if="loading" class="te-msg"><i class="spin"></i> Reading the table…</div>
    <div v-else class="te-scroll">
      <div class="te-page">
        <div class="te-title">
          <svg class="te-title-ico" aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M2 6.5h12M6.5 6.5V13" /></svg>
          <input v-model="tableName" class="te-title-input" spellcheck="false" maxlength="63" aria-label="Table name" />
          <span class="te-stats">{{ columnCount }} {{ columnCount === 1 ? 'column' : 'columns' }} · {{ fks.filter((f) => !f.dropped).length }} {{ fks.filter((f) => !f.dropped).length === 1 ? 'foreign key' : 'foreign keys' }}</span>
        </div>
        <p v-if="conn?.readOnly" class="csd-note">This connection is read-only: you can look, but the server refuses changes.</p>

        <section class="te-card" aria-label="Columns">
          <header class="te-card-head"><h3>Columns</h3><button type="button" class="te-add" @click="add"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9" /></svg>Add column</button></header>
          <div class="te-cols">
            <div class="te-colhead"><span>Name</span><span>Type</span><span>Keys and rules</span><span>Default</span><span></span></div>
            <div v-for="(c, i) in shown" :key="c.orig ?? `new${i}`" class="te-col" :class="stateOf(c)">
              <input v-model="c.name" class="te-in name" spellcheck="false" maxlength="63" :disabled="c.dropped" :aria-label="`Name of ${c.orig ?? 'new column'}`" placeholder="name" />
              <input v-model="c.type" class="te-in type" list="te-types" spellcheck="false" :disabled="c.dropped" :aria-label="`Type of ${c.name || 'column'}`" />
              <span class="te-chips">
                <button type="button" class="te-chip pk" :class="{ on: c.pk }" :aria-pressed="c.pk" :disabled="c.dropped" title="Primary key" @click="c.pk = !c.pk">PK</button>
                <button type="button" class="te-chip" :class="{ on: c.auto }" :aria-pressed="c.auto" :disabled="c.dropped" title="Counts up by itself (identity / auto increment)" @click="c.auto = !c.auto">AI</button>
                <button type="button" class="te-chip" :class="{ on: c.notNull || c.pk }" :aria-pressed="c.notNull || c.pk" :disabled="c.pk || c.dropped" title="Not null" @click="c.notNull = !c.notNull">NN</button>
                <span class="te-fkmark" :class="{ on: fkAt(c).length }" :title="fkAt(c).map(fkTip).join('\n')">{{ fkAt(c).length ? 'FK' : '' }}</span>
              </span>
              <input v-model="c.default" class="te-in dflt" spellcheck="false" :disabled="c.auto || c.dropped" placeholder="no default" :aria-label="`Default of ${c.name || 'column'}`" />
              <button type="button" class="te-x" :title="c.orig ? (c.dropped ? 'Keep this column' : 'Drop this column') : 'Remove'" :aria-label="c.dropped ? `Keep ${c.name}` : `Drop ${c.name || 'column'}`" @click="drop(rows.indexOf(c))">
                <svg v-if="c.dropped" aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>
                <svg v-else aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8.5h5l.5-8.5" /></svg>
              </button>
            </div>
            <datalist id="te-types"><option v-for="k in kinds" :key="k" :value="k" /></datalist>
          </div>
        </section>

        <section class="te-card" aria-label="Foreign keys">
          <header class="te-card-head"><h3>Foreign keys</h3><button type="button" class="te-add" @click="addFk"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9" /></svg>Add foreign key</button></header>
          <p v-if="!fks.length" class="te-none">No foreign keys. A foreign key makes a column point at a row of another table, and the database keeps them honest.</p>
          <div v-for="f in fks" :key="f.orig ?? `new${fks.indexOf(f)}`" class="te-fk" :class="fkState(f)">
            <div class="te-fk-head">
              <input v-model="f.name" class="te-in name" spellcheck="false" maxlength="63" :disabled="f.dropped" aria-label="Foreign key name" />
              <span class="te-arrow" aria-hidden="true">→</span>
              <select :value="refKey(f)" class="te-in" :disabled="f.dropped" aria-label="Table it points to" @change="pickTable(f, ($event.target as HTMLSelectElement).value)">
                <option value="" disabled>choose a table…</option>
                <option v-if="f.refTable && !tables.some((t) => t.key === refKey(f))" :value="refKey(f)">{{ f.refSchema }}.{{ f.refTable }}</option>
                <option v-for="t in tables" :key="t.key" :value="t.key">{{ t.label }}</option>
              </select>
              <button type="button" class="te-x" :title="f.orig ? (f.dropped ? 'Keep this foreign key' : 'Drop this foreign key') : 'Remove'" :aria-label="f.dropped ? `Keep ${f.name}` : `Drop ${f.name}`" @click="dropFk(f)">
                <svg v-if="f.dropped" aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>
                <svg v-else aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8.5h5l.5-8.5" /></svg>
              </button>
            </div>
            <div v-for="(p, pi) in f.pairs" :key="pi" class="te-pair">
              <select v-model="p.col" class="te-in" :disabled="f.dropped" aria-label="Column here">
                <option value="" disabled>column…</option>
                <option v-for="n in liveNames" :key="n" :value="n">{{ n }}</option>
                <option v-if="p.col && !liveNames.includes(p.col)" :value="p.col">{{ p.col }}</option>
              </select>
              <span class="te-arrow" aria-hidden="true">→</span>
              <select v-model="p.ref" class="te-in" :disabled="f.dropped || !f.refTable" aria-label="Column there">
                <option value="" disabled>{{ f.refTable ? 'column…' : 'pick the table first' }}</option>
                <option v-for="n in refColumns(f)" :key="n" :value="n">{{ n }}</option>
                <option v-if="p.ref && !refColumns(f).includes(p.ref)" :value="p.ref">{{ p.ref }}</option>
              </select>
              <button v-if="f.pairs.length > 1 && !f.dropped" type="button" class="te-x" aria-label="Remove this pair" @click="f.pairs.splice(pi, 1)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>
            </div>
            <div class="te-fk-foot">
              <button v-if="!f.dropped" type="button" class="te-link" @click="f.pairs.push({ col: '', ref: '' })">+ another column</button>
              <span class="qp-grow"></span>
              <label>On delete <select v-model="f.onDelete" class="te-in sm" :disabled="f.dropped"><option v-for="a in FK_ACTIONS" :key="a" :value="a">{{ a }}</option></select></label>
              <label>On update <select v-model="f.onUpdate" class="te-in sm" :disabled="f.dropped"><option v-for="a in FK_ACTIONS" :key="a" :value="a">{{ a }}</option></select></label>
            </div>
          </div>
        </section>
        <div class="te-room"></div>
      </div>

      <footer v-if="dirty" class="te-dock" aria-label="What will run">
        <div class="te-dock-in">
          <div class="te-dock-top">
            <strong>{{ changeCount }} {{ changeCount === 1 ? 'change' : 'changes' }}</strong>
            <span v-if="problem" class="te-problem">{{ problem }}</span>
            <span v-else class="te-hint">{{ steps.length }} {{ steps.length === 1 ? 'statement' : 'statements' }} · {{ driver === 'postgres' ? 'all or nothing' : 'one after the other, MySQL cannot undo' }}</span>
            <span class="qp-grow"></span>
            <button v-if="!problem" type="button" class="te-link" @click="showSql = !showSql">{{ showSql ? 'Hide SQL' : 'Show SQL' }}</button>
            <button class="btn" :disabled="busy" @click="revert">Revert</button>
            <button class="btn primary" :class="{ armed }" :disabled="!steps.length || busy || !!problem" @click="apply">{{ busy ? 'Applying…' : armed ? 'Click again: this loses data' : `Apply ${steps.length}` }}</button>
          </div>
          <template v-if="!problem">
            <pre v-if="showSql" class="te-sql">{{ steps.map((s) => s.sql).join('\n') }}</pre>
            <ul v-if="risky.length" class="te-risk"><li v-for="s in risky" :key="s.sql">{{ s.why }}</li></ul>
          </template>
          <p v-if="error" class="csd-error" role="alert">{{ error }}</p>
        </div>
      </footer>
    </div>
  </div>
</template>
