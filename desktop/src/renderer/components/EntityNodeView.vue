<script setup lang="ts">
import { computed, inject, nextTick, ref } from 'vue'
import { Handle, Position } from '@vue-flow/core'
import type { Column, NodeFx, NodeStyle } from '@shared/diagrams'
import { useFx } from '../composables/useFx'
import { styleVars } from '../diagramStyle'
import { itemOf } from '../diagramCatalog'

/**
 * A table: a name and its columns. Double-click the name to rename it, a column to edit it; the key mark cycles none, PK, FK.
 * Every column has a dot on each side, so relations are drawn from one column to another.
 */
const props = defineProps<{ id: string; selected?: boolean; data: { kind: string; label: string; color?: string | null; columns?: Column[]; style?: NodeStyle; fx?: NodeFx | null } }>()
const { fxClass, fxStyle } = useFx(() => props.data.fx)
const setColumns = inject<(nodeId: string, columns: Column[]) => void>('diagram-columns', () => undefined)
const rename = inject<(nodeId: string, text: string) => void>('diagram-rename', () => undefined)

const vars = computed(() => styleVars(props.data.style))
const columns = computed(() => props.data.columns ?? [])
const color = computed(() => props.data.color ?? itemOf(props.data.kind).color)
let counter = 0
const newId = () => `c${Date.now().toString(36)}${(counter++).toString(36)}`

// the title
const titling = ref(false)
const title = ref('')
const titleBox = ref<HTMLInputElement | null>(null)
async function startTitle() { title.value = props.data.label; titling.value = true; await nextTick(); titleBox.value?.focus(); titleBox.value?.select() }
function commitTitle() { if (!titling.value) return; titling.value = false; if (title.value !== props.data.label) rename(props.id, title.value) }

// one column at a time
const editing = ref<string | null>(null)
const nameText = ref('')
const typeText = ref('')
const nameBox = ref<HTMLInputElement[] | HTMLInputElement | null>(null)
async function startColumn(c: Column) {
  editing.value = c.id; nameText.value = c.name; typeText.value = c.type
  await nextTick()
  const el = Array.isArray(nameBox.value) ? nameBox.value[0] : nameBox.value
  el?.focus(); el?.select()
}
function commitColumn() {
  const id = editing.value; if (!id) return
  editing.value = null
  setColumns(props.id, columns.value.map((c) => (c.id === id ? { ...c, name: nameText.value.trim() || c.name, type: typeText.value.trim() } : c)))
}
function leave(e: FocusEvent) { if (!(e.relatedTarget as HTMLElement | null)?.closest('.en-edit-row')) commitColumn() }
function cycle(c: Column) {
  const key = !c.key ? 'pk' : c.key === 'pk' ? 'fk' : null
  setColumns(props.id, columns.value.map((x) => (x.id === c.id ? { ...x, key } : x)))
}
async function add() {
  const c: Column = { id: newId(), name: 'column', type: 'varchar', key: null }
  setColumns(props.id, [...columns.value, c])
  await nextTick(); void startColumn(c)
}
const remove = (id: string) => setColumns(props.id, columns.value.filter((c) => c.id !== id))
</script>

<template>
  <div class="en" :class="[`c-${color}`, `ls-${data.style?.line ?? 'auto'}`, { sel: selected }, fxClass]" :style="[vars, fxStyle]">
    <div class="en-head" @dblclick.stop="startTitle">
      <input v-if="titling" ref="titleBox" v-model="title" class="en-title-edit nodrag nopan" maxlength="80" aria-label="Table name" @keydown.enter.prevent="commitTitle" @keydown.esc.stop.prevent="titling = false" @blur="commitTitle" @mousedown.stop @dblclick.stop>
      <span v-else class="en-title">{{ data.label || 'table' }}</span>
      <Handle id="top" :position="Position.Top" type="source" class="fn-handle" />
      <Handle id="bottom" :position="Position.Bottom" type="source" class="fn-handle" />
    </div>
    <div v-for="c in columns" :key="c.id" class="en-row" :class="{ editing: editing === c.id }" @dblclick.stop="startColumn(c)">
      <Handle :id="`c:${c.id}:l`" :position="Position.Left" type="source" class="fn-handle en-handle" />
      <Handle :id="`c:${c.id}:r`" :position="Position.Right" type="source" class="fn-handle en-handle" />
      <button class="en-key nodrag" :class="c.key" :title="c.key === 'pk' ? 'Primary key (click to change)' : c.key === 'fk' ? 'Foreign key (click to change)' : 'Not a key (click to make it one)'" :aria-label="`Key of ${c.name}`" @click.stop="cycle(c)" @dblclick.stop>{{ c.key === 'pk' ? 'PK' : c.key === 'fk' ? 'FK' : '·' }}</button>
      <template v-if="editing === c.id">
        <span class="en-edit-row">
          <input ref="nameBox" v-model="nameText" class="en-input nodrag nopan" maxlength="80" aria-label="Column name" @keydown.enter.prevent="commitColumn" @keydown.esc.stop.prevent="editing = null" @blur="leave" @mousedown.stop @dblclick.stop>
          <input v-model="typeText" class="en-input en-type-input nodrag nopan" maxlength="40" aria-label="Column type" @keydown.enter.prevent="commitColumn" @keydown.esc.stop.prevent="editing = null" @blur="leave" @mousedown.stop @dblclick.stop>
        </span>
      </template>
      <template v-else>
        <span class="en-name">{{ c.name }}</span><span class="en-type">{{ c.type }}</span>
      </template>
      <button class="en-del nodrag" title="Remove the column" aria-label="Remove the column" @click.stop="remove(c.id)" @dblclick.stop><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>
    </div>
    <button class="en-add nodrag" @click.stop="add" @dblclick.stop>+ column</button>
  </div>
</template>
