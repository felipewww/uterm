<script setup lang="ts">
import { inject } from 'vue'
import { Handle, Position } from '@vue-flow/core'
import type { NodeKind } from '@shared/diagrams'

/** One box of a flow. Steps and decisions can open a diagram of their own: the small corner button is that zoom. */
const props = defineProps<{ id: string; selected?: boolean; data: { kind: NodeKind; label: string; hasChild?: boolean } }>()
const zoom = inject<(nodeId: string) => void>('diagram-zoom', () => undefined)
const canZoom = () => props.data.kind === 'step' || props.data.kind === 'decision'
const SIDES = [[Position.Top, 'top'], [Position.Right, 'right'], [Position.Bottom, 'bottom'], [Position.Left, 'left']] as const
</script>

<template>
  <div class="fn" :class="[`fn-${data.kind}`, { sel: selected, zoomed: data.hasChild }]">
    <div class="fn-body"><span class="fn-label">{{ data.label || (data.kind === 'start' ? 'Start' : data.kind === 'end' ? 'End' : data.kind === 'decision' ? 'Decision?' : data.kind === 'note' ? 'Note' : 'Step') }}</span></div>
    <button v-if="canZoom()" class="fn-zoom nodrag" :title="data.hasChild ? 'Open the diagram inside this step' : 'Create a diagram inside this step'" :aria-label="data.hasChild ? 'Open zoom' : 'Create zoom'" @click.stop="zoom(id)" @dblclick.stop>
      <svg aria-hidden="true" viewBox="0 0 16 16"><path v-if="data.hasChild" d="M6.5 3H3v3.5M9.5 3H13v3.5M6.5 13H3V9.5M9.5 13H13V9.5" /><path v-else d="M8 3.5v9M3.5 8h9" /></svg>
    </button>
    <Handle v-for="[pos, name] in SIDES" :id="name" :key="name" :position="pos" type="source" class="fn-handle" />
  </div>
</template>
