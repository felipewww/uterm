<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { DB_DRIVERS, DEFAULT_PORT, DRIVER_LABEL, type DbConnection, type DbDriver } from '@shared/databases'
import { clean, refreshConnections } from '../databases'
import DriverIcon from './DriverIcon.vue'

/**
 * A connection to a server: just where it is and who you are. The password goes straight to the encrypted key store; it is never shown again
 * (leave the field empty to keep the one saved). SSL encrypts the traffic but does not check the server's certificate.
 */
const props = defineProps<{ edit: DbConnection | null }>()
const emit = defineEmits<{ close: []; saved: [id: string] }>()

const e = props.edit
const name = ref(e?.name ?? '')
const driver = ref<DbDriver>(e?.driver ?? 'postgres')
const host = ref(e?.host ?? 'localhost')
const port = ref(String(e?.port ?? DEFAULT_PORT.postgres))
const database = ref(e?.database ?? '')
const user = ref(e?.user ?? '')
const password = ref('')
const clearPassword = ref(false)
const ssl = ref(e?.ssl ?? false)
const readOnly = ref(e?.readOnly ?? false)
const busy = ref(false)
const error = ref('')
const test = ref<{ ok: boolean; text: string } | null>(null)
const first = ref<HTMLInputElement | null>(null)
onMounted(() => first.value?.focus())

function pickDriver(d: DbDriver): void {
  if (Number(port.value) === DEFAULT_PORT[driver.value]) port.value = String(DEFAULT_PORT[d]) // the usual port follows the server type
  driver.value = d
}
const portNum = computed(() => Number(port.value))
const valid = computed(() => !!host.value.trim() && !!user.value.trim() && Number.isInteger(portNum.value) && portNum.value > 0 && portNum.value < 65536)
const typed = (): string | undefined => (clearPassword.value ? '' : password.value ? password.value : undefined)
const form = () => ({ name: name.value.trim() || `${user.value.trim()}@${host.value.trim()}`, driver: driver.value, host: host.value.trim(), port: portNum.value, database: database.value.trim(), user: user.value.trim(), ssl: ssl.value, readOnly: readOnly.value })

async function runTest(): Promise<void> {
  if (!valid.value || busy.value) return
  busy.value = true; test.value = null; error.value = ''
  try {
    const r = await window.echo.databases.test({ ...form(), ...(e ? { id: e.id } : {}), password: typed() }) as { version: string; ms: number }
    test.value = { ok: true, text: `Connected in ${r.ms} ms. ${r.version.split(' on ')[0]}` }
  } catch (x) { test.value = { ok: false, text: clean(x) } } finally { busy.value = false }
}
async function save(): Promise<void> {
  if (!valid.value || busy.value) return
  busy.value = true; error.value = ''
  try {
    const saved = (e
      ? await window.echo.databases.update({ ...form(), id: e.id, password: typed() })
      : await window.echo.databases.create({ ...form(), password: typed() })) as DbConnection
    await refreshConnections()
    emit('saved', saved.id)
  } catch (x) { error.value = clean(x) } finally { busy.value = false }
}
</script>

<template>
  <div class="modal-backdrop" v-backdrop-close="() => emit('close')" @keydown.esc="emit('close')">
    <div class="modal cd" role="dialog" aria-label="Connection">
      <header class="nm-head">
        <h2>{{ edit ? 'Edit connection' : 'New connection' }}</h2>
        <button class="icon-btn" aria-label="Close" @click="emit('close')"><svg class="x" viewBox="0 0 16 16"><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
      </header>

      <div class="cd-drivers" role="radiogroup" aria-label="Server type">
        <button v-for="d in DB_DRIVERS" :key="d" class="cd-driver" :class="[d, { active: driver === d }]" role="radio" :aria-checked="driver === d" @click="pickDriver(d)">
          <DriverIcon :driver="d" />{{ DRIVER_LABEL[d] }}
        </button>
      </div>

      <label class="nm-field"><span class="nm-label">Name <small>(optional)</small></span><input ref="first" v-model="name" placeholder="e.g. Local app database" maxlength="80" @keydown.enter="save" /></label>
      <div class="cd-row">
        <label class="nm-field grow"><span class="nm-label">Host</span><input v-model="host" placeholder="localhost" spellcheck="false" @keydown.enter="save" /></label>
        <label class="nm-field port"><span class="nm-label">Port</span><input v-model="port" inputmode="numeric" spellcheck="false" @keydown.enter="save" /></label>
      </div>
      <label class="nm-field"><span class="nm-label">Database <small>(optional)</small></span><input v-model="database" placeholder="app" spellcheck="false" @keydown.enter="save" /></label>
      <div class="cd-row">
        <label class="nm-field grow"><span class="nm-label">User</span><input v-model="user" autocomplete="off" spellcheck="false" @keydown.enter="save" /></label>
        <label class="nm-field grow"><span class="nm-label">Password</span>
          <input v-model="password" type="password" autocomplete="new-password" :disabled="clearPassword" :placeholder="edit?.hasPassword && !clearPassword ? 'Saved. Type to replace it' : ''" @keydown.enter="save" />
        </label>
      </div>
      <button v-if="edit?.hasPassword" class="cd-link" type="button" @click="clearPassword = !clearPassword; password = ''">{{ clearPassword ? 'Keep the saved password' : 'Remove the saved password' }}</button>

      <label class="cd-check"><input v-model="ssl" type="checkbox" /><span><strong>Use SSL</strong><small>Encrypts the traffic. The server's certificate is not checked. MySQL 8 needs it for its usual login.</small></span></label>
      <label class="cd-check"><input v-model="readOnly" type="checkbox" /><span><strong>Read-only</strong><small>The server refuses anything that writes, whatever you type.</small></span></label>

      <p v-if="test" class="cd-test" :class="{ ok: test.ok, bad: !test.ok }" role="status">{{ test.text }}</p>
      <p v-if="error" class="error-text">{{ error }}</p>
      <div class="modal-actions">
        <button class="btn" :disabled="!valid || busy" @click="runTest">{{ busy && !error ? 'Working…' : 'Test' }}</button>
        <span class="cd-grow"></span>
        <button class="btn" @click="emit('close')">Cancel</button>
        <button class="btn primary" :disabled="!valid || busy" @click="save">{{ edit ? 'Save' : 'Add connection' }}</button>
      </div>
    </div>
  </div>
</template>
