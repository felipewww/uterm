<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { DbHistoryItem } from '@shared/databases'
import { clearHistory, loadHistory } from '../databases'

/** What was run on this connection, newest first. Click one to put its text in the editor. */
const props = defineProps<{ connId: string }>()
const emit = defineEmits<{ use: [sql: string]; close: [] }>()
const items = ref<DbHistoryItem[] | null>(null)
const sure = ref(false)
const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago` }
const preview = (sql: string) => sql.split('\n').filter((l) => l.trim()).slice(0, 3).join('\n')
async function clear(): Promise<void> {
  if (!sure.value) { sure.value = true; setTimeout(() => { sure.value = false }, 3500); return }
  await clearHistory(props.connId); items.value = []; sure.value = false
}
const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') emit('close') }
onMounted(async () => { items.value = await loadHistory(props.connId); window.addEventListener('keydown', onKey) })
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="qh" role="dialog" aria-label="History" @click.stop>
    <header class="qh-head">
<strong>History</strong><small>this connection</small><span class="qh-grow"></span>
      <button v-if="items?.length" class="qh-clear" :class="{ armed: sure }" @click="clear">{{ sure ? 'Click again to clear' : 'Clear' }}</button>
    </header>
    <p v-if="items === null" class="qh-note">Loading…</p>
    <p v-else-if="!items.length" class="qh-note">Nothing run yet. Every query you run on this connection is kept here.</p>
    <ul v-else class="qh-list">
      <li v-for="h in items" :key="h.id">
        <button class="qh-item" :class="{ bad: h.error }" :title="h.sql" @click="emit('use', h.sql)">
          <pre>{{ preview(h.sql) }}</pre>
          <span class="qh-meta">{{ ago(h.at) }}<template v-if="h.error"> · failed: {{ h.error }}</template><template v-else> · {{ h.ms }} ms · {{ h.rows }} {{ h.rows === 1 ? 'row' : 'rows' }}</template></span>
        </button>
      </li>
    </ul>
  </div>
</template>
