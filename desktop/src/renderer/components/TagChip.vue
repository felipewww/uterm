<script setup lang="ts">
import { tagColor } from '../tagColors'

defineProps<{ name: string }>()
</script>

<template>
  <span class="tk-tag" :style="{ '--tag': tagColor(name) }">{{ name }}</span>
</template>
