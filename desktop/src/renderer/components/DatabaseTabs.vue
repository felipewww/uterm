<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { dbs, closeQuery, connectionOf, renameTab, showQuery } from '../databases'
import { inDatabases } from '../store'
import DriverIcon from './DriverIcon.vue'

/** The open SQL tabs, along the top, in the order they were opened. The strip belongs to the database module only. */
defineEmits<{ create: [] }>()
/** Double-click a tab to name it. Enter keeps the name, Esc leaves it as it was. */
const editing = ref<string | null>(null)
const text = ref('')
async function startRename(id: string, title: string): Promise<void> { editing.value = id; text.value = title; await nextTick(); const el = document.querySelector<HTMLInputElement>('.tab-rename'); el?.focus(); el?.select() }
function commit(): void { const id = editing.value; editing.value = null; if (id) renameTab(id, text.value) }
const on = (id: string) => inDatabases.value && dbs.current === id

// The strip scrolls sideways when the tabs do not fit; the arrows (like the ones of the terminal tabs) page it, and the wheel moves it.
const strip = ref<HTMLElement | null>(null)
const more = reactive({ left: false, right: false })
function measure(): void {
  const el = strip.value
  if (!el) return
  more.left = el.scrollLeft > 1
  more.right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
}
function onWheel(e: WheelEvent): void {
  const el = strip.value
  if (el && Math.abs(e.deltaY) > Math.abs(e.deltaX)) { el.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 32 : 1); e.preventDefault() }
}
const page = (dir: -1 | 1): void => strip.value?.scrollBy({ left: dir * Math.max(160, strip.value.clientWidth * 0.7), behavior: 'smooth' })
/** The tab on screen is brought into view. */
function reveal(id: string | null): void {
  const box = strip.value
  const tab = id ? box?.querySelector<HTMLElement>(`[data-tab="${id}"]`) : null
  if (!box || !tab) return
  if (tab.offsetLeft - 8 < box.scrollLeft) box.scrollLeft = tab.offsetLeft - 8
  else if (tab.offsetLeft + tab.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = tab.offsetLeft + tab.offsetWidth - box.clientWidth + 8
}
// the arrows take room when they appear, so the tab is brought into view again once the strip has its final size
const settle = (): void => { reveal(dbs.current); measure(); requestAnimationFrame(() => { reveal(dbs.current); measure() }) }
watch(() => [dbs.current, dbs.tabs.length], async () => { await nextTick(); settle() })
let sizes: ResizeObserver | undefined
onMounted(() => { if (strip.value) { sizes = new ResizeObserver(measure); sizes.observe(strip.value) } settle() })
onBeforeUnmount(() => sizes?.disconnect())
</script>

<template>
  <div class="tabbar databases" @wheel="onWheel">
    <button v-if="more.left || more.right" class="tab-scroll left" title="Scroll the tabs left" aria-label="Scroll the tabs left" :disabled="!more.left" @click="page(-1)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg></button>
    <div ref="strip" class="tabs" role="tablist" aria-label="Open SQL tabs" @scroll="measure">
      <div
        v-for="t in dbs.tabs" :key="t.id" :data-tab="t.id" class="tab db-tab" role="tab" tabindex="0" :aria-selected="on(t.id)" :class="{ active: on(t.id) }" :title="`${t.title} · ${connectionOf(t.connId)?.name ?? 'deleted connection'}\nDouble-click to rename`"
        @click="showQuery(t.id)" @keydown.enter="showQuery(t.id)" @auxclick.middle.prevent="closeQuery(t.id)"
      >
        <i v-if="t.running" class="spin"></i>
        <DriverIcon v-else :driver="connectionOf(t.connId)?.driver ?? 'postgres'" />
        <input v-if="editing === t.id" v-model="text" class="tab-rename" maxlength="40" aria-label="Tab name" @click.stop @dblclick.stop @mousedown.stop @keydown.enter.stop.prevent="commit" @keydown.esc.stop.prevent="editing = null" @blur="commit" />
        <span v-else class="tab-title" @dblclick.stop="startRename(t.id, t.title)">{{ t.title }}</span>
        <button class="tab-close" title="Close this tab" aria-label="Close this tab" @click.stop="closeQuery(t.id)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>
      </div>
    </div>
    <button v-if="more.left || more.right" class="tab-scroll right" title="Scroll the tabs right" aria-label="Scroll the tabs right" :disabled="!more.right" @click="page(1)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M6 3.5 10.5 8 6 12.5" /></svg></button>
    <button class="tab-new" title="New connection" aria-label="New connection" @click="$emit('create')">
      <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9" /></svg>
    </button>
  </div>
</template>
