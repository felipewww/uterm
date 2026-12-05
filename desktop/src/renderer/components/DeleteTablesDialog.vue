<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { DRIVER_LABEL, type DbConnection } from '@shared/databases'
import { clean, dropTables } from '../databases'

/** The last look before tables are dropped: which connection, which database or schema, which tables. The button is the only way through; Esc and Cancel leave everything as it was. */
const props = defineProps<{ connection: DbConnection; schema: string; tables: string[] }>()
const emit = defineEmits<{ close: []; done: [] }>()
const mysql = computed(() => props.connection.driver === 'mysql')
const force = ref(false)
const busy = ref(false)
const error = ref('')
const many = computed(() => props.tables.length > 1)
const dependent = computed(() => /depend|foreign key|referenced/i.test(error.value))
async function go(): Promise<void> {
  if (busy.value) return
  busy.value = true; error.value = ''
  try { await dropTables(props.connection.id, props.schema, props.tables, force.value); emit('done'); emit('close') } catch (e) { error.value = clean(e) } finally { busy.value = false }
}
const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); emit('close') } }
onMounted(() => window.addEventListener('keydown', onKey, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true))
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" v-backdrop-close="() => emit('close')">
      <div class="modal exm dtd" role="alertdialog" aria-labelledby="dtd-title">
        <header>
          <h2 id="dtd-title">Delete {{ many ? `${tables.length} tables` : 'table' }}?</h2>
          <p>This removes {{ many ? 'them' : 'it' }} and {{ many ? 'their' : 'its' }} rows for good. It cannot be undone.</p>
        </header>
        <dl class="dtd-where">
          <dt>Connection</dt><dd><strong>{{ connection.name }}</strong> <small>{{ DRIVER_LABEL[connection.driver] }} · {{ connection.user }}@{{ connection.host }}:{{ connection.port }}</small></dd>
          <dt>{{ mysql ? 'Database' : 'Schema' }}</dt><dd><strong>{{ schema }}</strong><small v-if="!mysql && connection.database"> in database {{ connection.database }}</small></dd>
          <dt>{{ many ? 'Tables' : 'Table' }}</dt>
          <dd><ul class="dtd-list"><li v-for="t in tables" :key="t">{{ t }}</li></ul></dd>
        </dl>
        <label class="dtd-force"><input v-model="force" type="checkbox" /><span>{{ mysql ? 'Ignore foreign keys from other tables while deleting' : 'Also delete what depends on them' }}<small>{{ mysql ? 'rows elsewhere that point at these tables are left pointing at nothing' : 'foreign keys of other tables and views that use them (CASCADE)' }}</small></span></label>
        <p v-if="connection.readOnly" class="csd-note">This connection is read-only, so the server will refuse.</p>
        <p v-if="error" class="csd-error" role="alert">{{ error }}<template v-if="dependent && !force"><br />Other tables point at {{ many ? 'these' : 'this one' }}: tick the box above to delete anyway.</template></p>
        <footer>
          <button type="button" class="btn" autofocus @click="emit('close')">Cancel</button>
          <button type="button" class="btn danger-solid" :disabled="busy" @click="go">{{ busy ? 'Deleting…' : many ? `Delete ${tables.length} tables` : 'Delete table' }}</button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
