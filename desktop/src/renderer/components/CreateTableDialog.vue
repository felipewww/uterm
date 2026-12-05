<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { createTableSql, DRIVER_LABEL, newTableProblem, type DbConnection, type NewColumn } from '@shared/databases'
import { TYPE_GROUPS } from '@shared/columnTypes'
import { clean, createTable, openQuery } from '../databases'

/** Design a table: its columns, keys and defaults. The CREATE TABLE is shown as it will run; Create runs it, or open it in a SQL tab to edit it by hand first. */
const props = defineProps<{ connection: DbConnection; schema: string }>()
const emit = defineEmits<{ close: [] }>()
const name = ref('')
const blank = (o: Partial<NewColumn> = {}): NewColumn => ({ name: '', type: 'varchar(255)', notNull: false, pk: false, auto: false, default: '', ...o })
const cols = reactive<NewColumn[]>([blank({ name: 'id', type: props.connection.driver === 'postgres' ? 'bigint' : 'bigint', pk: true, auto: true, notNull: true }), blank()])
const kinds = TYPE_GROUPS.flatMap((g) => g.types).map((t) => (t.params ? `${t.id}(${t.start ?? ''})` : t.id))
const add = () => { if (cols.length < 200) cols.push(blank()) }
const remove = (i: number) => { cols.splice(i, 1) }
const filled = computed(() => cols.filter((c) => c.name.trim() || c.pk))
const problem = computed(() => newTableProblem(name.value, filled.value))
const sql = computed(() => (problem.value ? '' : createTableSql(props.connection.driver, props.schema, name.value, filled.value)))
const busy = ref(false)
const error = ref('')
async function go(): Promise<void> {
  if (problem.value || busy.value) return
  busy.value = true; error.value = ''
  try { await createTable(props.connection.id, sql.value); emit('close') } catch (e) { error.value = clean(e) } finally { busy.value = false }
}
function inEditor(): void { if (sql.value) { openQuery(props.connection.id, { sql: sql.value, title: name.value.trim(), schema: props.schema }); emit('close') } }
const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); emit('close') } }
onMounted(() => window.addEventListener('keydown', onKey, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true))
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" v-backdrop-close="() => emit('close')">
      <form class="modal exm ctd" role="dialog" aria-label="New table" @submit.prevent="go">
        <header><h2>New table</h2><p>In <strong>{{ schema }}</strong> on {{ connection.name }} ({{ DRIVER_LABEL[connection.driver] }}).</p></header>
        <label class="exm-field"><span>Table name</span><input v-model="name" maxlength="63" spellcheck="false" autofocus placeholder="customers" /></label>
        <div class="ctd-grid" role="group" aria-label="Columns">
          <div class="ctd-row ctd-headrow"><span>Column</span><span>Type</span><span title="Primary key">PK</span><span title="Counts up by itself">Auto</span><span title="Not null">NN</span><span>Default</span><span></span></div>
          <div v-for="(c, i) in cols" :key="i" class="ctd-row">
            <input v-model="c.name" spellcheck="false" maxlength="63" :aria-label="`Name of column ${i + 1}`" placeholder="name" />
            <input v-model="c.type" list="ctd-types" spellcheck="false" :aria-label="`Type of ${c.name || 'column ' + (i + 1)}`" />
            <input v-model="c.pk" type="checkbox" :aria-label="`${c.name || 'column'} is a primary key`" />
            <input v-model="c.auto" type="checkbox" :aria-label="`${c.name || 'column'} counts up by itself`" />
            <input v-model="c.notNull" type="checkbox" :disabled="c.pk" :checked="c.pk || c.notNull" :aria-label="`${c.name || 'column'} is not null`" />
            <input v-model="c.default" spellcheck="false" :disabled="c.auto" placeholder="none" :aria-label="`Default of ${c.name || 'column'}`" />
            <button type="button" class="ctd-x" :aria-label="`Remove ${c.name || 'column ' + (i + 1)}`" @click="remove(i)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>
          </div>
          <datalist id="ctd-types"><option v-for="k in kinds" :key="k" :value="k" /></datalist>
          <button type="button" class="btn small ctd-add" @click="add">+ Add column</button>
        </div>
        <pre v-if="sql" class="ctd-sql">{{ sql }}</pre>
        <p v-else-if="name.trim() || filled.length > 1" class="csd-note">{{ problem }}</p>
        <p v-if="error" class="csd-error" role="alert">{{ error }}</p>
        <footer>
          <button type="button" class="btn" @click="emit('close')">Cancel</button>
          <button type="button" class="btn" :disabled="!sql" title="Opens the statement in a SQL tab, to change it before running" @click="inEditor">Open in SQL tab</button>
          <button class="btn primary" type="submit" :disabled="!sql || busy">{{ busy ? 'Creating…' : 'Create table' }}</button>
        </footer>
      </form>
    </div>
  </Teleport>
</template>
