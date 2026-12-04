<script setup lang="ts">
import { computed, inject, nextTick, ref, type Ref } from 'vue'
import { Handle, Position } from '@vue-flow/core'
import { NodeResizeControl, ResizeControlVariant } from '@vue-flow/node-resizer'
import type { ErColumn } from '@shared/diagrams'

/** A table of the data model: its name and its columns. Double-click the name to rename it. Columns are edited in the panel on the right. */
const props = defineProps<{ id: string; selected?: boolean; data: { name: string; columns: ErColumn[]; domain?: boolean } }>()
const resized = inject<(id: string, w: number, x: number) => void>('er-size', () => undefined)
const onResized = (e: { params: { width: number; x: number } }) => resized(props.id, e.params.width, e.params.x)
const rename = inject<(id: string, name: string) => void>('er-rename', () => undefined)
/** Columns lit because the line the pointer is on (or the selected one) joins them. */
const hot = inject<Ref<Set<string>>>('er-hot', ref(new Set<string>()))
const columns = computed(() => props.data.columns ?? [])

const editing = ref(false)
const text = ref('')
const box = ref<HTMLInputElement | null>(null)
async function start() { text.value = props.data.name; editing.value = true; await nextTick(); box.value?.focus(); box.value?.select() }
function commit() { if (!editing.value) return; editing.value = false; if (text.value.trim() && text.value !== props.data.name) rename(props.id, text.value.trim()) }
</script>

<template>
  <div class="et" :class="{ sel: selected, domain: data.domain }">
    <NodeResizeControl v-for="side in ['left', 'right'] as const" :key="side" :node-id="id" :variant="ResizeControlVariant.Line" :position="side" :min-width="170" :max-width="900" class="et-grip nodrag" @resize-end="onResized" />
    <div class="et-head" @dblclick.stop="start">
      <input v-if="editing" ref="box" v-model="text" class="et-edit nodrag nopan" maxlength="80" aria-label="Table name" @keydown.enter.prevent="commit" @keydown.esc.stop.prevent="editing = false" @blur="commit" @mousedown.stop @dblclick.stop>
      <span v-else class="et-name">{{ data.name || 'table' }}</span>
      <span v-if="data.domain && !editing" class="et-tag" title="Domain table: its rows are seeded">domain</span>
    </div>
    <div v-for="c in columns" :key="c.id" class="et-row" :class="{ hot: hot.has(c.id) }">
      <Handle :id="`c:${c.id}:l`" :position="Position.Left" type="source" class="et-handle et-col" />
      <Handle :id="`c:${c.id}:r`" :position="Position.Right" type="source" class="et-handle et-col" />
      <span class="et-key" :class="{ pk: c.pk, fk: !c.pk && c.fk }">{{ c.pk ? 'PK' : c.fk ? 'FK' : '' }}</span>
      <span class="et-col-name" :class="{ opt: !c.pk && !c.nn }">{{ c.name }}</span>
      <span class="et-type">{{ c.type }}</span>
      <span class="et-uq" :title="c.unique && !c.pk ? 'Unique: no two rows share this value' : undefined">{{ c.unique && !c.pk ? 'UQ' : '' }}</span>
      <span class="et-ai" :title="c.autoIncrement ? 'Auto increment: the database fills in the next number' : undefined">{{ c.autoIncrement ? 'AI' : '' }}</span>
      <span class="et-un" :title="c.unsigned ? 'Unsigned: no negative values' : undefined">{{ c.unsigned ? 'UN' : '' }}</span>
      <span class="et-null" :class="{ req: c.pk || c.nn }" :title="c.pk || c.nn ? 'Required: cannot be empty (not null)' : 'Nullable: can be empty'">{{ c.pk || c.nn ? 'NN' : '?' }}</span>
    </div>
    <div v-if="!columns.length" class="et-row et-none">no columns</div>
  </div>
</template>
