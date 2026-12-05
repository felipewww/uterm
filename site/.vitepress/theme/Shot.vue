<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { withBase } from 'vitepress'

/** A screenshot from public/screens/. It hides itself while the file does not exist, so pages can name screenshots before they are taken. */
const props = defineProps<{ name: string; alt: string; caption?: string }>()
const ok = ref(true)
const img = ref<HTMLImageElement | null>(null)
// the error can fire before hydration, so check once mounted too
onMounted(() => { if (img.value && img.value.complete && img.value.naturalWidth === 0) ok.value = false })
</script>

<template>
  <figure v-if="ok" class="shot">
    <img ref="img" :src="withBase(`/screens/${props.name}`)" :alt="props.alt" loading="lazy" @error="ok = false" />
    <figcaption v-if="props.caption">{{ props.caption }}</figcaption>
  </figure>
</template>
