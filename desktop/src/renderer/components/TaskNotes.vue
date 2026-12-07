<script setup lang="ts">
import { ref } from 'vue'

/** Notes, each with the moment it was saved: add, rewrite, remove. Used by a task and by the new-task dialog. */
defineProps<{ notes: Array<{ id: string; at: number; text: string; by?: 'you' | 'agent' }> }>()
const emit = defineEmits<{ add: [text: string]; edit: [id: string, text: string]; remove: [id: string] }>()
const text = ref('')
function add(): void {
  const t = text.value.trim()
  if (!t) return
  text.value = ''
  emit('add', t)
}
function rewrite(n: { id: string; text: string }, e: Event): void {
  const t = (e.target as HTMLTextAreaElement).value.trim()
  if (!t) emit('remove', n.id)
  else if (t !== n.text) emit('edit', n.id, t)
}
const at = (n: number): string => new Date(n).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
defineExpose({ flush: add })
</script>

<template>
  <h4>Notes <small v-if="notes.length">{{ notes.length }}</small></h4>
  <div class="tkc">
    <div v-for="n in notes" :key="n.id" class="tkc-row note">
      <div>
        <textarea class="tkc-text" rows="1" :value="n.text" maxlength="4000" aria-label="Note" @change="rewrite(n, $event)"></textarea>
        <time>{{ at(n.at) }}<template v-if="n.by === 'agent'"> · agent</template></time>
      </div>
      <button type="button" class="tkc-x" aria-label="Remove note" @click="emit('remove', n.id)">×</button>
    </div>
    <div class="tkc-row add">
      <span aria-hidden="true">+</span>
      <textarea v-model="text" class="tkc-text" rows="1" maxlength="4000" placeholder="Write a note and press Enter" aria-label="New note" @keydown.enter.exact.prevent="add"></textarea>
    </div>
  </div>
</template>
