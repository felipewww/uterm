<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { CATALOG, itemOf, type CatalogItem } from '../diagramCatalog'
import { elements, loadLibrary, removeEntry, saveEntry, type ElementDraft } from '../diagramLibrary'
import ElementEditor from './ElementEditor.vue'

/** The elements you can add, by group. Click one to put it in the middle of the canvas, or drag it where you want it. */
const emit = defineEmits<{ add: [item: CatalogItem] }>()
onMounted(() => { void loadLibrary() })
const query = ref('')
const closed = ref<Record<string, boolean>>({ cloud: false })
/** Your own elements, as palette items: the icon's look with your name, colour and style. */
const mine = computed<CatalogItem[]>(() => elements().map((e) => ({ ...itemOf(e.data.icon), kind: e.data.icon, label: e.name, name: e.name, color: e.data.color, ...(e.data.style ? { style: e.data.style } : {}), lib: e.id })))
const groups = computed(() => {
  const q = query.value.trim().toLowerCase()
  const all = [{ id: 'mine', label: 'My elements', items: mine.value }, ...CATALOG.filter((g) => !g.hidden)]
  if (!q) return all.map((g) => ({ ...g, open: !closed.value[g.id] }))
  return all.map((g) => ({ ...g, open: true, items: g.items.filter((i) => `${i.label} ${i.words ?? ''} ${g.label}`.toLowerCase().includes(q)) })).filter((g) => g.items.length)
})
const styleOf = (i: CatalogItem) => {
  const v: Record<string, string> = {}
  if (i.style?.ink) v['--nc'] = i.style.ink
  return v
}
function drag(e: DragEvent, item: CatalogItem) {
  e.dataTransfer?.setData('application/x-uterm-element', JSON.stringify({ kind: item.kind, label: item.label, color: item.color, name: item.name, style: item.style }))
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy'
}

// make, change or delete one of your own
const editor = ref<{ draft: ElementDraft; editing: boolean } | null>(null)
const fresh = () => { editor.value = { draft: { id: crypto.randomUUID(), name: '', icon: 'ic-cloud', color: 'blue' }, editing: false } }
function edit(i: CatalogItem) {
  const e = elements().find((x) => x.id === i.lib)
  if (e) editor.value = { draft: { id: e.id, name: e.name, icon: e.data.icon, color: e.data.color, style: e.data.style }, editing: true }
}
const failed = ref('')
async function keep(d: ElementDraft) {
  failed.value = ''
  try {
    const style = d.style && Object.keys(d.style).length ? d.style : undefined
    await saveEntry({ id: d.id, type: 'element', name: d.name.trim(), data: { icon: d.icon, color: d.color, ...(style ? { style } : {}) } })
    editor.value = null
  } catch (e) { failed.value = (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }
}
async function discard(id: string) { try { await removeEntry(id); editor.value = null } catch (e) { failed.value = (e as Error).message } }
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
          <button v-if="g.id === 'mine'" class="dp-item dp-new" title="Make your own element: pick an icon, a name and colours" @click="fresh"><span class="dp-ico"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg></span><span class="dp-label">New element</span></button>
          <button v-for="i in g.items" :key="i.kind + i.label" class="dp-item" :class="`c-${i.color}`" :title="`Add ${i.label}`" draggable="true" @click="emit('add', i)" @dragstart="drag($event, i)">
            <span class="dp-ico" :class="`shape-${i.shape}`" :style="styleOf(i)">
              <img v-if="i.img" :src="i.img" alt="">
              <svg v-else-if="i.icon" aria-hidden="true" viewBox="0 0 24 24"><path v-for="(d, n) in i.icon" :key="n" :d="d" /></svg>
            </span>
            <span class="dp-label">{{ i.label }}</span>
            <span v-if="i.lib" class="dp-edit" role="button" tabindex="0" title="Edit this element" :aria-label="`Edit ${i.label}`" @click.stop="edit(i)" @keydown.enter.stop="edit(i)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 13l.7-3L10.500 3.200l2.300 2.300L6 12.300zM9 4.700l2.300 2.300" /></svg></span>
          </button>
        </div>
      </section>
      <p v-if="!groups.length" class="dp-none">Nothing matches "{{ query }}".</p>
    </div>
    <ElementEditor v-if="editor" :draft="editor.draft" :editing="editor.editing" @save="keep" @remove="discard" @close="editor = null" />
    <p v-if="failed" class="ee-problem" role="alert">{{ failed }}</p>
  </aside>
</template>
