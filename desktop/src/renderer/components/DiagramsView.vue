<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { refreshDiagrams, showDiagram, store } from '../store'
import DiagramCanvas from './DiagramCanvas.vue'
import ErCanvas from './ErCanvas.vue'

/** The open diagram, full width. Each open diagram is a tab of its own; going into a zoom changes what the tab shows. */
onMounted(() => { void refreshDiagrams() })
const isModel = computed(() => store.diagrams.find((d) => d.id === store.diagramId)?.kind === 'er')
</script>

<template>
  <div class="dv">
    <div class="dv-main">
      <ErCanvas v-if="store.diagramId && isModel" :id="store.diagramId" :key="store.diagramId" :all="store.diagrams" />
      <DiagramCanvas v-else-if="store.diagramId" :id="store.diagramId" :key="store.diagramId" :all="store.diagrams" @open="(to) => showDiagram(store.diagramId!, to)" @changed="refreshDiagrams" />
      <p v-else class="dv-blank">Open a diagram from the + menu.</p>
    </div>
  </div>
</template>
