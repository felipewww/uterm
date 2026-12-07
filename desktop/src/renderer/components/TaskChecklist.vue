<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ChecklistItem } from '@shared/tasks'

/** A flat checklist: add, rewrite, tick, drag to reorder. Used by a task and by the new-task dialog. */
const props = defineProps<{ items: ChecklistItem[] }>()
const emit = defineEmits<{ change: [items: ChecklistItem[]] }>()
const percent = computed(() => (props.items.length ? Math.round(props.items.filter((c) => c.done).length / props.items.length * 100) : 0))
const text = ref('')
function add(): void {
  const t = text.value.trim()
  if (!t) return
  text.value = ''
  emit('change', [...props.items, { id: crypto.randomUUID(), text: t, done: false }])
}
const patch = (id: string, p: Partial<ChecklistItem>) => emit('change', props.items.map((c) => (c.id === id ? { ...c, ...p } : c)))
const remove = (id: string) => emit('change', props.items.filter((c) => c.id !== id))
function rename(c: ChecklistItem, e: Event): void { const t = (e.target as HTMLInputElement).value.trim(); if (!t) remove(c.id); else if (t !== c.text) patch(c.id, { text: t }) }
const dragged = ref<number | null>(null)
function drop(to: number): void {
  const from = dragged.value; dragged.value = null
  if (from === null || from === to) return
  const next = [...props.items]; const [moved] = next.splice(from, 1); next.splice(to, 0, moved!)
  emit('change', next)
}
/** What is typed but not yet added counts too, when the form around it is saved. */
defineExpose({ flush: add })
</script>

<template>
  <h4>Checklist <small v-if="items.length">{{ items.filter((c) => c.done).length }}/{{ items.length }}</small></h4>
  <div v-if="items.length" class="tkc-progress"><i :style="{ width: percent + '%' }"></i></div>
  <div class="tkc">
    <div v-for="(c, i) in items" :key="c.id" class="tkc-row" :class="{ done: c.done }" draggable="true" @dragstart="dragged = i" @dragover.prevent @drop.prevent="drop(i)">
      <input type="checkbox" :checked="c.done" :aria-label="c.text" @change="patch(c.id, { done: !c.done })" />
      <input class="tkc-text" :value="c.text" maxlength="500" aria-label="Checklist item" @change="rename(c, $event)" @keydown.enter.prevent="rename(c, $event)" />
      <button type="button" class="tkc-x" aria-label="Remove item" @click="remove(c.id)">×</button>
    </div>
    <div class="tkc-row add">
      <span aria-hidden="true">+</span>
      <input v-model="text" class="tkc-text" maxlength="500" placeholder="Add an item and press Enter" aria-label="New checklist item" @keydown.enter.exact.prevent="add" />
    </div>
  </div>
</template>
