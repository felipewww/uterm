<script setup lang="ts">
import { computed, inject, nextTick, ref } from 'vue'
import { Handle, Position } from '@vue-flow/core'
import { NodeResizer } from '@vue-flow/node-resizer'
import type { NodeFx, NodeStyle } from '@shared/diagrams'
import { styleVars } from '../diagramStyle'
import { itemOf } from '../diagramCatalog'
import { useFx } from '../composables/useFx'

/**
 * One element of a flow. Its look comes from the catalog (shape, icon) and its colour; the corner button on anything but a note or a
 * terminal opens the diagram inside it (the zoom). Double-click edits the text in place.
 */
const props = defineProps<{ id: string; selected?: boolean; data: { kind: string; label: string; color?: string | null; hasChild?: boolean; style?: NodeStyle; width?: number | null; fx?: NodeFx | null } }>()
const { fxClass, fxStyle } = useFx(() => props.data.fx)
const zoom = inject<(nodeId: string) => void>('diagram-zoom', () => undefined)
const rename = inject<(nodeId: string, text: string) => void>('diagram-rename', () => undefined)
const resized = inject<(nodeId: string, width: number, height: number, x: number, y: number) => void>('diagram-size', () => undefined)

const item = computed(() => itemOf(props.data.kind))
const color = computed(() => props.data.color ?? item.value.color)
const vars = computed(() => styleVars(props.data.style))
/** Notes and steps can be dragged to the size you want; the text wraps inside. */
const resizable = computed(() => item.value.shape === 'note' || item.value.shape === 'box')
const sized = computed(() => resizable.value && props.data.width != null)
const onResized = (e: { params: { width: number; height: number; x: number; y: number } }) => resized(props.id, Math.round(e.params.width), Math.round(e.params.height), e.params.x, e.params.y)
const canZoom = computed(() => item.value.shape !== 'note' && item.value.shape !== 'pill')
const shown = computed(() => props.data.label || item.value.name || ({ box: 'Step', diamond: 'Decision?', note: 'Note', pill: 'Terminal', card: '', entity: 'table' })[item.value.shape])

// Enter keeps the text (Shift+Enter for a new line), Esc leaves it as it was.
const editing = ref(false)
const text = ref('')
const field = ref<HTMLTextAreaElement | null>(null)
async function startEdit() {
  text.value = props.data.label
  editing.value = true
  await nextTick()
  field.value?.focus(); field.value?.select()
}
function commit() { if (!editing.value) return; editing.value = false; if (text.value !== props.data.label) rename(props.id, text.value) }

const SIDES = [[Position.Top, 'top'], [Position.Right, 'right'], [Position.Bottom, 'bottom'], [Position.Left, 'left']] as const
</script>

<template>
  <div class="fn" :class="[`fn-${item.shape}`, `c-${color}`, `ls-${data.style?.line ?? 'auto'}`, { sel: selected, zoomed: data.hasChild, sized }, fxClass]" :style="[vars, fxStyle]">
    <NodeResizer v-if="resizable" :is-visible="!!selected" :min-width="110" :min-height="48" @resize-end="onResized" />
    <template v-if="item.shape === 'card' || item.shape === 'diamond'">
      <div class="fn-tile" :class="{ 'is-diamond': item.shape === 'diamond' }" @dblclick.stop="startEdit">
        <img v-if="item.img" :src="item.img" class="fn-img" alt="">
        <svg v-else aria-hidden="true" viewBox="0 0 24 24"><path v-for="(d, i) in item.icon" :key="i" :d="d" /></svg>
        <button v-if="canZoom" class="fn-zoom nodrag" :title="data.hasChild ? 'Open the sub-diagram of this' : 'Create a sub-diagram inside this'" :aria-label="data.hasChild ? 'Open sub-diagram' : 'Create sub-diagram'" @click.stop="zoom(id)" @dblclick.stop>
          <svg aria-hidden="true" viewBox="0 0 16 16"><path v-if="data.hasChild" d="M6.5 3H3v3.5M9.5 3H13v3.5M6.5 13H3V9.5M9.5 13H13V9.5" /><path v-else d="M8 3.5v9M3.5 8h9" /></svg>
        </button>
        <Handle v-for="[pos, name] in SIDES" :id="name" :key="name" :position="pos" type="source" class="fn-handle" />
      </div>
      <div class="fn-name" @dblclick.stop="startEdit">
        <textarea v-if="editing" ref="field" v-model="text" class="fn-edit nodrag nopan nowheel" rows="1" maxlength="400" aria-label="Name" @keydown.enter.exact.prevent="commit" @keydown.esc.stop.prevent="editing = false" @blur="commit" @mousedown.stop @dblclick.stop />
        <span v-else class="fn-label">{{ shown }}</span>
      </div>
    </template>
    <template v-else>
      <div class="fn-body" @dblclick.stop="startEdit">
        <textarea v-if="editing" ref="field" v-model="text" class="fn-edit nodrag nopan nowheel" rows="2" maxlength="400" aria-label="Box text" @keydown.enter.exact.prevent="commit" @keydown.esc.stop.prevent="editing = false" @blur="commit" @mousedown.stop @dblclick.stop />
        <span v-else class="fn-label">{{ shown }}</span>
      </div>
      <button v-if="canZoom" class="fn-zoom nodrag" :title="data.hasChild ? 'Open the sub-diagram of this' : 'Create a sub-diagram inside this'" :aria-label="data.hasChild ? 'Open sub-diagram' : 'Create sub-diagram'" @click.stop="zoom(id)" @dblclick.stop>
        <svg aria-hidden="true" viewBox="0 0 16 16"><path v-if="data.hasChild" d="M6.5 3H3v3.5M9.5 3H13v3.5M6.5 13H3V9.5M9.5 13H13V9.5" /><path v-else d="M8 3.5v9M3.5 8h9" /></svg>
      </button>
      <Handle v-for="[pos, name] in SIDES" :id="name" :key="name" :position="pos" type="source" class="fn-handle" />
    </template>
  </div>
</template>
