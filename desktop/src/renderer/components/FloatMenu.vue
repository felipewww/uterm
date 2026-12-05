<script setup lang="ts">
import { onMounted, ref } from 'vue'

/**
 * The one floating menu of the app (right-click menus and the like). It sits where it was asked to, slides back inside the window when it would
 * leave it, and keeps clicks and right-clicks from reaching what is under it. What goes inside: MenuItem, MenuLabel-style `.menu-label`, `.menu-sep`.
 * Give it `left` + `bottom` instead of `x` + `y` to open upwards from a point (a button near the bottom edge).
 */
const props = defineProps<{ x?: number; y?: number; left?: number; bottom?: number; title?: string; subtitle?: string }>()
const el = ref<HTMLElement | null>(null)
const shift = ref({ dx: 0, dy: 0 })
const EDGE = 8
onMounted(() => {
  const r = el.value?.getBoundingClientRect()
  if (!r) return
  let dx = 0; let dy = 0
  if (r.right > window.innerWidth - EDGE) dx = window.innerWidth - EDGE - r.right
  if (r.left + dx < EDGE) dx = EDGE - r.left
  if (props.bottom === undefined) {
    if (r.bottom > window.innerHeight - EDGE) dy = window.innerHeight - EDGE - r.bottom
    if (r.top + dy < EDGE) dy = EDGE - r.top
  }
  shift.value = { dx, dy }
})
</script>

<template>
  <div
    ref="el" class="menu" role="menu" :style="{ ...(bottom !== undefined ? { left: (left ?? x ?? 0) + 'px', bottom: bottom + 'px' } : { left: (x ?? left ?? 0) + 'px', top: (y ?? 0) + 'px' }), transform: `translate(${shift.dx}px, ${shift.dy}px)` }"
    @click.stop @contextmenu.prevent
  >
    <div v-if="title" class="menu-head">
      <slot name="icon" />
      <strong>{{ title }}</strong>
      <small v-if="subtitle">{{ subtitle }}</small>
    </div>
    <slot />
  </div>
</template>
