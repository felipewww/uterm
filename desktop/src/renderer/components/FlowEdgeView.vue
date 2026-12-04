<script setup lang="ts">
import { computed, inject, ref, type Ref } from 'vue'
import { BaseEdge, EdgeLabelRenderer, Position, getBezierPath, getSmoothStepPath, getStraightPath, type EdgeProps } from '@vue-flow/core'
import type { EdgeShape } from '@shared/diagrams'

/** An arrow between two elements: an optional label in the middle and an optional "1", "N", "0..1" or "0..N" at either end. */
const props = defineProps<EdgeProps>()
const geometry = computed(() => {
  const at = { sourceX: props.sourceX, sourceY: props.sourceY, sourcePosition: props.sourcePosition, targetX: props.targetX, targetY: props.targetY, targetPosition: props.targetPosition }
  const shape = (props.data as { shape?: EdgeShape | null } | undefined)?.shape ?? 'step'
  if (shape === 'curve') return getBezierPath(at)
  if (shape === 'straight') return getStraightPath(at)
  return getSmoothStepPath({ ...at, borderRadius: shape === 'round' ? 28 : 8 })
})
const diagramColor = inject<Ref<string | null>>('dc-line-color', ref(null))
/** Its own color, else the diagram's, else the theme's. */
const tint = computed(() => (props.data as { color?: string | null } | undefined)?.color ?? diagramColor.value ?? null)
const head = computed(() => ({ fill: tint.value ?? 'var(--edge-default)', stroke: tint.value ?? 'var(--edge-default)' }))
const ends = computed(() => (props.data as { from?: string | null; to?: string | null } | undefined) ?? {})
// where the text sits: just off the element, beside the line
function near(x: number, y: number, pos: Position) {
  if (pos === Position.Right) return { x: x + 14, y: y - 11 }
  if (pos === Position.Left) return { x: x - 14, y: y - 11 }
  if (pos === Position.Top) return { x: x + 12, y: y - 14 }
  return { x: x + 12, y: y + 14 }
}
const a = computed(() => near(props.sourceX, props.sourceY, props.sourcePosition))
const b = computed(() => near(props.targetX, props.targetY, props.targetPosition))
</script>

<template>
  <defs>
    <marker :id="`fe-head-${id}`" viewBox="-10 -10 20 20" refX="0" refY="0" markerWidth="18" markerHeight="18" orient="auto-start-reverse"><polyline points="-5,-4 0,0 -5,4 -5,-4" :style="head" stroke-linecap="round" stroke-linejoin="round" stroke-width="1" /></marker>
  </defs>
  <BaseEdge :id="id" :path="geometry[0]" :style="tint ? { '--fe': tint } : undefined" :marker-end="ends.from || ends.to ? undefined : `url(#fe-head-${id})`" :label="label" :label-x="geometry[1]" :label-y="geometry[2]" />
  <EdgeLabelRenderer>
    <div v-if="ends.from" class="fe-end nodrag nopan" :style="{ transform: `translate(-50%, -50%) translate(${a.x}px, ${a.y}px)` }">{{ ends.from }}</div>
    <div v-if="ends.to" class="fe-end nodrag nopan" :style="{ transform: `translate(-50%, -50%) translate(${b.x}px, ${b.y}px)` }">{{ ends.to }}</div>
  </EdgeLabelRenderer>
</template>
