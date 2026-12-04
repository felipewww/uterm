<script setup lang="ts">
import { computed, ref } from 'vue'
import { CATALOG, type CatalogItem } from '../diagramCatalog'

/** The elements you can add, by group. Click one to put it in the middle of the canvas, or drag it where you want it. */
const emit = defineEmits<{ add: [item: CatalogItem] }>()
const query = ref('')
const closed = ref<Record<string, boolean>>({ aws: true, azure: true })
const groups = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return CATALOG.map((g) => ({ ...g, open: !closed.value[g.id] }))
  return CATALOG.map((g) => ({ ...g, open: true, items: g.items.filter((i) => `${i.label} ${i.words ?? ''} ${g.label}`.toLowerCase().includes(q)) })).filter((g) => g.items.length)
})
function drag(e: DragEvent, item: CatalogItem) {
  e.dataTransfer?.setData('application/x-uterm-element', JSON.stringify({ kind: item.kind, label: item.label }))
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy'
}
</script>

<template>
  <aside class="dp" aria-label="Elements">
    <label class="dp-search"><svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="6.75" cy="6.75" r="4.25" /><path d="m10 10 3.25 3.25" /></svg><input v-model="query" type="search" placeholder="Find an element" aria-label="Find an element"></label>
    <div class="dp-scroll">
      <section v-for="g in groups" :key="g.id" class="dp-group">
        <button class="dp-head" :aria-expanded="g.open" @click="closed[g.id] = !closed[g.id]">
          <svg class="dp-chev" :class="{ shut: !g.open }" aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 6.25 3.5 3.5 3.5-3.5" /></svg>{{ g.label }}<small>{{ g.items.length }}</small>
        </button>
        <div v-if="g.open" class="dp-items">
          <button v-for="i in g.items" :key="i.kind + i.label" class="dp-item" :class="`c-${i.color}`" :title="`Add ${i.label}`" draggable="true" @click="emit('add', i)" @dragstart="drag($event, i)">
            <span class="dp-ico" :class="`shape-${i.shape}`">
              <svg v-if="i.icon" aria-hidden="true" viewBox="0 0 24 24"><path v-for="(d, n) in i.icon" :key="n" :d="d" /></svg>
            </span>
            <span class="dp-label">{{ i.label }}</span>
          </button>
        </div>
      </section>
      <p v-if="!groups.length" class="dp-none">Nothing matches "{{ query }}".</p>
    </div>
  </aside>
</template>
