<script setup lang="ts">
import { computed, inject, ref, type Ref } from 'vue'
import { BaseEdge, Position, getSmoothStepPath, type EdgeProps } from '@vue-flow/core'

/** A relationship, drawn in crow's-foot notation: a bar for "one", a fork for "many", a circle where the end may be empty. */
const props = defineProps<EdgeProps>()
/** Lines whose foreign key and referenced key have different types: drawn red and dashed. */
const badIds = inject<Ref<Set<string>>>('er-bad', ref(new Set<string>()))
/** The end that gets a circle, worked out from the foreign key being nullable. */
const optionalEnds = inject<Ref<Map<string, 'from' | 'to'>>>('er-optional', ref(new Map<string, 'from' | 'to'>()))
/** While a table is selected: the lines that touch it are lit, the others fade. */
const lit = inject<Ref<{ active: boolean; ids: Set<string> }>>('er-lit', ref({ active: false, ids: new Set<string>() }))
const isLit = computed(() => lit.value.ids.has(props.id))
const faded = computed(() => lit.value.active && !isLit.value)
const bad = computed(() => badIds.value.has(props.id))
type End = { end: 'one' | 'many'; optional: boolean }
const d = computed(() => props.data as { fromEnd: 'one' | 'many'; toEnd: 'one' | 'many' } | undefined)
const path = computed(() => getSmoothStepPath({ sourceX: props.sourceX, sourceY: props.sourceY, sourcePosition: props.sourcePosition, targetX: props.targetX, targetY: props.targetY, targetPosition: props.targetPosition, borderRadius: 6 }))

// the symbol is drawn once, pointing away from the table to the right, then turned to where the line leaves the table
const TURN: Record<string, number> = { [Position.Right]: 0, [Position.Left]: 180, [Position.Top]: -90, [Position.Bottom]: 90 }
function symbol(e: End): { lines: string; ring: string } {
  const foot = 'M0 -7 12 0 0 7M0 0h12'
  if (e.end === 'one') return e.optional ? { lines: 'M9 -6v12', ring: 'M12.5 0a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0' } : { lines: 'M9 -6v12M14 -6v12', ring: '' }
  return { lines: foot, ring: '' }
}
const ends = computed(() => {
  if (!d.value) return []
  const a: End = { end: d.value.fromEnd, optional: optionalEnds.value.get(props.id) === 'from' }
  const b: End = { end: d.value.toEnd, optional: optionalEnds.value.get(props.id) === 'to' }
  return [
    { ...symbol(a), tf: `translate(${props.sourceX} ${props.sourceY}) rotate(${TURN[props.sourcePosition] ?? 0})` },
    { ...symbol(b), tf: `translate(${props.targetX} ${props.targetY}) rotate(${TURN[props.targetPosition] ?? 0})` }
  ]
})
</script>

<template>
  <BaseEdge :id="id" :path="path[0]" :class="{ bad, lit: isLit, faded }" />
  <g v-for="(e, i) in ends" :key="i" :transform="e.tf" class="er-end" :class="{ bad, lit: isLit, faded }">
    <path v-if="e.ring" :d="e.ring" class="er-ring" />
    <path :d="e.lines" />
  </g>
</template>
