<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { DRIVER_LABEL, type DbConnection } from '@shared/databases'
import { clean, createSchema } from '../databases'

/** Makes a schema (PostgreSQL) or a database (MySQL) on the connection. The server's own answer is shown here when it refuses (no permission, already there…). */
const props = defineProps<{ connection: DbConnection }>()
const emit = defineEmits<{ close: []; created: [name: string] }>()
const word = computed(() => (props.connection.driver === 'mysql' ? 'database' : 'schema'))
const name = ref('')
const busy = ref(false)
const error = ref('')
async function go(): Promise<void> {
  const n = name.value.trim()
  if (!n || busy.value) return
  busy.value = true; error.value = ''
  try { await createSchema(props.connection.id, n); emit('created', n); emit('close') } catch (e) { error.value = clean(e) } finally { busy.value = false }
}
const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); emit('close') } }
onMounted(() => window.addEventListener('keydown', onKey, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true))
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" v-backdrop-close="() => emit('close')">
      <form class="modal exm csd" role="dialog" :aria-label="`New ${word}`" @submit.prevent="go">
        <header><h2>New {{ word }}</h2><p>On <strong>{{ connection.name }}</strong> ({{ DRIVER_LABEL[connection.driver] }}). It is created empty, with the server's defaults.</p></header>
        <label class="exm-field"><span>Name</span><input v-model="name" maxlength="63" spellcheck="false" autofocus :placeholder="word === 'database' ? 'my_database' : 'my_schema'" /></label>
        <p v-if="connection.readOnly" class="csd-note">This connection is read-only, so the server will refuse it.</p>
        <p v-if="error" class="csd-error" role="alert">{{ error }}</p>
        <footer>
          <button type="button" class="btn" @click="emit('close')">Cancel</button>
          <button class="btn primary" type="submit" :disabled="!name.trim() || busy">{{ busy ? 'Creating…' : `Create ${word}` }}</button>
        </footer>
      </form>
    </div>
  </Teleport>
</template>
