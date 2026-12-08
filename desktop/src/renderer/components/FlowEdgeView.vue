<script setup lang="ts">
import { computed, inject, ref, type Ref } from 'vue'
import { BaseEdge, EdgeLabelRenderer, Position, getBezierPath, getSmoothStepPath, getStraightPath, type EdgeProps } from '@vue-flow/core'
import type { EdgeEnd, EdgeFlow, EdgeShape, EdgeStroke } from '@shared/diagrams'

import { defaultShape } from '../diagramStyle'

/** An arrow between two elements: an optional "1", "N", "0..1" or "0..N" at either end. */
const props = defineProps<EdgeProps>()
const geometry = computed(() => {
  const at = { sourceX: props.sourceX, sourceY: props.sourceY, sourcePosition: props.sourcePosition, targetX: props.targetX, targetY: props.targetY, targetPosition: props.targetPosition }
  const shape = (props.data as { shape?: EdgeShape | null } | undefined)?.shape ?? defaultShape.value
  if (shape === 'curve') return getBezierPath(at)
  if (shape === 'straight') return getStraightPath(at)
  return getSmoothStepPath({ ...at, borderRadius: shape === 'round' ? 28 : 8 })
})
const diagramColor = inject<Ref<string | null>>('dc-line-color', ref(null))
/** Its own color, else the diagram's, else the theme's. */
const tint = computed(() => (props.data as { color?: string | null } | undefined)?.color ?? diagramColor.value ?? null)
const head = computed(() => ({ fill: tint.value ?? 'var(--edge-default)', stroke: tint.value ?? 'var(--edge-default)' }))
const playing = inject<Ref<boolean>>('dc-playing', ref(false))
const flow = computed(() => (props.data as { flow?: EdgeFlow | null } | undefined)?.flow ?? null)
/** One run takes `run` seconds (a round trip counts twice) and is followed by the rest; the dot is drawn only during the run. */
const motion = computed(() => {
  const f = flow.value
  if (!f) return null
  const run = f.dir === 'both' ? f.seconds * 2 : f.seconds
  const total = run + f.every
  const share = run / total
  const fade = Math.min(0.04, share / 4)
  const full = share >= 0.999
  const [points, times] = f.dir === 'forward' ? (full ? ['0;1', '0;1'] : ['0;1;1', `0;${share};1`])
    : f.dir === 'back' ? (full ? ['1;0', '0;1'] : ['1;0;0', `0;${share};1`])
    : (full ? ['0;1;0', '0;0.5;1'] : ['0;1;0;0', `0;${share / 2};${share};1`])
  const opacity = { values: '0;1;1;0;0', times: `0;${fade};${Math.max(fade, share - fade)};${share};1` }
  const gap = f.every > 0 ? f.seconds * 0.3 : total / f.dots
  return { total, points, times, opacity, gap, color: f.color ?? 'var(--accent, #3b9dff)' }
})
/** What each end shows. Older diagrams that wrote 1, N… at the ends keep them and no arrowhead unless an end was chosen. */
const marks = computed(() => {
  const d = props.data as { tail?: EdgeEnd; head?: EdgeEnd; from?: string | null; to?: string | null } | undefined
  const legacy = !!(d?.from || d?.to)
  return { tail: d?.tail ?? 'none', head: d?.head ?? (legacy ? 'none' : 'arrow') }
})
const strokeStyle = computed(() => {
  const k = (props.data as { stroke?: EdgeStroke } | undefined)?.stroke
  return k === 'dashed' ? { strokeDasharray: '7 5' } : k === 'dotted' ? { strokeDasharray: '0.1 5.5', strokeLinecap: 'round' as const } : {}
})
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
    <marker v-for="side in (['tail', 'head'] as const)" :id="`fe-${side}-${id}`" :key="side" viewBox="-10 -10 20 20" refX="0" refY="0" markerWidth="12" markerHeight="12" orient="auto-start-reverse">
      <polyline v-if="marks[side] === 'arrow'" points="-5,-4 0,0 -5,4 -5,-4" :style="head" stroke-linecap="round" stroke-linejoin="round" stroke-width="1" />
      <rect v-else-if="marks[side] === 'square'" x="-8" y="-4" width="8" height="8" rx="1" :style="head" stroke-width="0" />
      <circle v-else-if="marks[side] === 'circle'" cx="-4" cy="0" r="4" :style="head" stroke-width="0" />
    </marker>
  </defs>
  <BaseEdge :id="id" :path="geometry[0]" :style="{ ...(tint ? { '--fe': tint } : {}), ...strokeStyle }" :marker-start="marks.tail === 'none' ? undefined : `url(#fe-tail-${id})`" :marker-end="marks.head === 'none' ? undefined : `url(#fe-head-${id})`" />
  <g v-if="playing && motion" class="fe-dots" aria-hidden="true">
    <circle v-for="i in flow!.dots" :key="i" r="3" opacity="0" :style="{ fill: motion.color, filter: `drop-shadow(0 0 2px ${motion.color})` }">
      <animateMotion :path="geometry[0]" :dur="`${motion.total}s`" repeatCount="indefinite" calcMode="linear" :keyPoints="motion.points" :keyTimes="motion.times" :begin="`${-(i - 1) * motion.gap}s`" />
      <animate attributeName="opacity" :dur="`${motion.total}s`" repeatCount="indefinite" :values="motion.opacity.values" :keyTimes="motion.opacity.times" :begin="`${-(i - 1) * motion.gap}s`" />
    </circle>
  </g>
  <EdgeLabelRenderer>
    <div v-if="ends.from" class="fe-end nodrag nopan" :style="{ transform: `translate(-50%, -50%) translate(${a.x}px, ${a.y}px)` }">{{ ends.from }}</div>
    <div v-if="ends.to" class="fe-end nodrag nopan" :style="{ transform: `translate(-50%, -50%) translate(${b.x}px, ${b.y}px)` }">{{ ends.to }}</div>
  </EdgeLabelRenderer>
</template>
