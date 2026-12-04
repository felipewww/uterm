<script setup lang="ts">
import { computed } from 'vue'
import { BaseEdge, EdgeLabelRenderer, Position, getSmoothStepPath, type EdgeProps } from '@vue-flow/core'

/** An arrow between two elements: an optional label in the middle and an optional "1", "N", "0..1" or "0..N" at either end. */
const props = defineProps<EdgeProps>()
const geometry = computed(() => getSmoothStepPath({ sourceX: props.sourceX, sourceY: props.sourceY, sourcePosition: props.sourcePosition, targetX: props.targetX, targetY: props.targetY, targetPosition: props.targetPosition, borderRadius: 8 }))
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
  <BaseEdge :id="id" :path="geometry[0]" :marker-end="ends.from || ends.to ? undefined : markerEnd" :label="label" :label-x="geometry[1]" :label-y="geometry[2]" />
  <EdgeLabelRenderer>
    <div v-if="ends.from" class="fe-end nodrag nopan" :style="{ transform: `translate(-50%, -50%) translate(${a.x}px, ${a.y}px)` }">{{ ends.from }}</div>
    <div v-if="ends.to" class="fe-end nodrag nopan" :style="{ transform: `translate(-50%, -50%) translate(${b.x}px, ${b.y}px)` }">{{ ends.to }}</div>
  </EdgeLabelRenderer>
</template>
