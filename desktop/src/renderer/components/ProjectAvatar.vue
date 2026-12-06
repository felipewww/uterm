<script setup lang="ts">
import { computed } from 'vue'
import ProjectIcon, { markIcon } from './ProjectIcon.vue'

/** The mark of a project: the icon or initials chosen for it (else the first letter of its name), on its colour (else the module's). */
const props = defineProps<{ name: string; badge?: string; color?: string; small?: boolean }>()
const icon = computed(() => markIcon(props.badge))
const text = computed(() => props.badge || (props.name.trim().slice(0, 1) || '?').toUpperCase())
</script>

<template>
  <span class="pj-avatar" :class="{ small }" :style="color ? { '--av': color } : undefined" aria-hidden="true"><ProjectIcon v-if="icon" :name="icon" /><template v-else>{{ text }}</template></span>
</template>
