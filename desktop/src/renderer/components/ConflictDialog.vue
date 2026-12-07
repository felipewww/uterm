<script setup lang="ts">
import { ref, watch } from 'vue'
import { resolveConflict, sync } from '../sync'

/** A diagram that was edited here and on another computer at the same time. Nothing is merged and nothing is lost: you pick which version stays. */
const emit = defineEmits<{ close: [] }>()
const busy = ref('')
const ago = (t: number): string => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago` }
async function pick(id: string, keep: 'mine' | 'cloud'): Promise<void> { busy.value = id + keep; try { await resolveConflict(id, keep) } finally { busy.value = '' } }
watch(() => sync.conflicts.length, (n) => { if (!n) emit('close') })
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" v-backdrop-close="() => emit('close')">
      <div class="modal exm" role="dialog" aria-labelledby="conf-title">
        <header>
          <h2 id="conf-title">Two versions of the same thing</h2>
          <p>These were changed on another computer while you also edited them here. uTerm did not overwrite either one.</p>
        </header>
        <ul class="conf-list">
          <li v-for="c in sync.conflicts" :key="c.id">
            <strong>{{ c.name }}</strong>
            <small>{{ c.kind === 'er' ? 'Data model' : c.kind === 'task' ? 'Task' : c.kind === 'doc' ? 'Document' : 'Diagram' }} · {{ c.target === 'folder' ? 'the shared folder' : 'the cloud' }} has version {{ c.remoteVersion }} · found {{ ago(c.since) }}</small>
            <div class="conf-actions">
              <button type="button" class="btn" :disabled="!!busy" title="Your version replaces the other copy, so your other computer gets it" @click="pick(c.id, 'mine')">{{ busy === c.id + 'mine' ? 'Saving…' : 'Keep mine' }}</button>
              <button type="button" class="btn" :disabled="!!busy" title="The other copy replaces yours here. Yours is saved as a separate copy, so nothing is lost" @click="pick(c.id, 'cloud')">{{ busy === c.id + 'cloud' ? 'Applying…' : 'Use the other copy (keep mine as a copy)' }}</button>
            </div>
          </li>
        </ul>
        <footer><button type="button" class="btn" autofocus @click="emit('close')">Decide later</button></footer>
      </div>
    </div>
  </Teleport>
</template>
